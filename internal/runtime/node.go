package runtime

import (
	"context"
	"fmt"
	"sync/atomic"
	"time"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/mutation"
	"github.com/shAsh-cy/switchyard/internal/groupcommit"
)

// NodeSpec describes one actor of the deployment.
type NodeSpec struct {
	ID      core.NodeID
	Factory core.Factory
	Store   core.Storage
	// Genesis is passed to banks; the sandbox leaves it empty and opens
	// accounts with MsgOpenAccount.
	Genesis core.Genesis
}

// node runs one actor: a goroutine that drains its mailbox serially, with
// group commit and rebuild after failure (see the package documentation).
type node struct {
	rt     *Runtime
	spec   NodeSpec
	box    *mailbox
	group  *group
	cause  Cause
	actor  core.Actor
	inputs []input
	// parts are the transactions the current drain touched, for stage
	// timings; empty when Deps.Timings is nil.
	parts []drainStage
	// sent are the transactions of the messages the current drain sent, for
	// stage timings; empty when Deps.Timings is nil.
	sent []core.TxnID
	// decided are the transactions whose outcome the current drain
	// decides, for stage timings; empty when Deps.Timings is nil.
	decided []core.TxnID
	ready   atomic.Bool
	starts  int
}

func newNode(rt *Runtime, spec NodeSpec) *node {
	n := &node{rt: rt, spec: spec, box: newMailbox(rt.cfg.MailboxSize)}
	// Staged events go to the buffered observer, which holds them with the
	// drain's other observations until the merged write is durable
	// (ADR 0013). The runtime is never built with mutations.
	n.group = groupcommit.New[Observation, armed](commitStore{Storage: spec.Store, n: n},
		bufferedObserver{n: n}, mutation.Set{})
	n.inputs = make([]input, 0, rt.cfg.MaxDrain)
	return n
}

func (n *node) env() core.Env {
	return core.Env{
		Node:     n.spec.ID,
		Clock:    &nodeClock{time: n.rt.deps.Time, group: n.group},
		Rand:     n.rt.deps.Rand,
		Net:      groupNet{n: n},
		Store:    n.group,
		Observer: bufferedObserver{n: n},
		IDs:      n.rt.deps.IDs,
		Auth:     n.rt.deps.Auth,
		Config:   n.rt.cfg.Protocol,
		Genesis:  n.spec.Genesis,
		Banks:    n.rt.cfg.Banks,
	}
}

// run is the actor goroutine. It returns when ctx ends. The runtime's
// queued count includes this actor's recovery (added by Start) and every
// input of a drain until the drain has committed or failed.
func (n *node) run(ctx context.Context) {
	ok := n.recoverUntilReady(ctx)
	n.rt.queued.Add(-1)
	for ok && n.next(ctx) {
		err := n.process()
		if err != nil {
			n.rt.queued.Add(1)
			n.fail(err)
			ok = n.recoverUntilReady(ctx)
			n.rt.queued.Add(-1)
		}
		n.rt.queued.Add(-int64(len(n.inputs)))
	}
}

// next blocks until at least one input is queued, then takes up to
// MaxDrain inputs. It returns false when ctx ends.
func (n *node) next(ctx context.Context) bool {
	limit := n.rt.cfg.MaxDrain
	n.inputs = n.box.takeTimers(n.inputs[:0], limit)
	if len(n.inputs) == 0 {
		select {
		case <-ctx.Done():
			return false
		case q := <-n.box.msgs:
			n.inputs = append(n.inputs, input{msg: q.msg, queued: q.at})
		case <-n.box.signal:
		}
		n.inputs = n.box.takeTimers(n.inputs, limit-len(n.inputs))
	}
	n.inputs = n.box.takeMessages(n.inputs, limit-len(n.inputs))
	return true
}

// process hands the drained inputs to the actor and commits them as one.
func (n *node) process() error {
	timed := n.rt.deps.Timings != nil
	var start time.Time
	if timed {
		start = time.Now()
	}
	for i := range n.inputs {
		n.group.Step()
		sent := len(n.sent)
		if err := n.step(&n.inputs[i]); err != nil {
			return err
		}
		if timed {
			n.touch(&n.inputs[i], start, sent)
		}
	}
	return n.commit()
}

// touch notes the transaction of in for stage timings, with the time it
// waited in the mailbox until the drain started at start. An input without
// a transaction, such as a ClientPay, is attributed to the transactions of
// the messages its step sent from index sent on.
func (n *node) touch(in *input, start time.Time, sent int) {
	var queue time.Duration
	if !in.isTimer && !in.queued.IsZero() {
		queue = start.Sub(in.queued)
	}
	txn := in.msg.Txn
	if in.isTimer {
		txn = in.timer.Txn
	}
	if txn != 0 {
		n.addPart(txn, queue)
		return
	}
	for _, t := range n.sent[sent:] {
		if t != 0 {
			n.addPart(t, queue)
		}
	}
}

func (n *node) addPart(txn core.TxnID, queue time.Duration) {
	for i := range n.parts {
		if n.parts[i].txn == txn {
			n.parts[i].queue += queue
			return
		}
	}
	n.parts = append(n.parts, drainStage{txn: txn, queue: queue})
}

func (n *node) step(in *input) error {
	if in.isTimer {
		n.cause = Cause{Kind: CauseTimer, Timer: in.timer.Kind}
		if err := n.actor.Fire(in.timer); err != nil {
			return fmt.Errorf("runtime: %s fire %s: %w", n.spec.ID, in.timer.Kind, err)
		}
		return nil
	}
	m := &in.msg
	if err := n.rt.deps.Auth.Verify(m); err != nil {
		n.rt.transport.drop(m, "unauthenticated")
		return nil
	}
	n.cause = Cause{Kind: CauseMessage, Msg: m.Kind, Result: m.Result, From: m.From}
	if err := n.actor.Handle(m); err != nil {
		return fmt.Errorf("runtime: %s handle %s: %w", n.spec.ID, m.Kind, err)
	}
	return nil
}

// commit writes the drain's merged batch and, only if that succeeds,
// releases the buffered effects: observations, then messages, then timers
// (groupcommit.Group.Commit, with the node as the Releaser).
func (n *node) commit() error {
	if t := n.rt.deps.Timings; t != nil && !n.group.Pending() && len(n.parts) > 0 {
		t.recordQueue(RoleOf(n.spec.ID), n.parts)
	}
	err := n.group.Commit(n)
	n.parts = n.parts[:0]
	n.sent = n.sent[:0]
	n.decided = n.decided[:0]
	if err != nil {
		return fmt.Errorf("runtime: %s commit: %w", n.spec.ID, err)
	}
	return nil
}

// recordStages records the stage timings of the drain whose merged write
// took commit and ended at end.
func (n *node) recordStages(commit time.Duration, end time.Time) {
	t := n.rt.deps.Timings
	if t == nil || len(n.parts) == 0 {
		return
	}
	role := RoleOf(n.spec.ID)
	t.recordQueue(role, n.parts)
	t.recordCommit(role, n.parts, commit, end, n.decided)
}

// postTimer queues a fired timer, counting it as queued before it becomes
// visible to the loop.
func (n *node) postTimer(gen uint64, t core.Timer) {
	n.rt.queued.Add(1)
	if !n.box.postTimer(gen, t) {
		n.rt.queued.Add(-1)
	}
}

// discardTimers invalidates the timers of the current incarnation.
func (n *node) discardTimers() {
	n.rt.queued.Add(-int64(n.box.invalidateTimers()))
}

// fail drops the drain's effects and the actor. Timers armed by the dropped
// actor are invalidated, as timers do not survive a crash.
func (n *node) fail(err error) {
	n.rt.deps.Log.Error("actor failed; rebuilding from storage", "node", n.spec.ID.String(), "err", err)
	n.ready.Store(false)
	n.parts = n.parts[:0]
	n.sent = n.sent[:0]
	n.decided = n.decided[:0]
	n.group.Abort()
	n.actor = nil
	n.discardTimers()
	n.rt.record(&Observation{Event: core.Event{Kind: core.EvCrash, Node: n.spec.ID}, At: n.rt.deps.Time.Now()})
}

// recoverUntilReady rebuilds the actor, retrying with capped exponential
// backoff. It returns false if ctx ends first.
func (n *node) recoverUntilReady(ctx context.Context) bool {
	wait := n.rt.cfg.RebuildBackoff
	for {
		err := n.rebuild(ctx)
		if err == nil {
			n.ready.Store(true)
			return true
		}
		n.rt.deps.Log.Error("actor recovery failed", "node", n.spec.ID.String(), "err", err, "retry_in", wait)
		fired := make(chan struct{})
		n.rt.deps.Time.AfterFunc(wait, func() { close(fired) })
		select {
		case <-ctx.Done():
			return false
		case <-fired:
		}
		wait = min(2*wait, n.rt.cfg.RebuildBackoffCap)
	}
}

// Fencer is implemented by a Storage whose commits can become durable after
// its Update has returned an error, such as pgstore.Store after a lost
// connection. Fence must make every batch written before it either durable
// before it returns or never durable, so that the state Recover loads
// afterwards cannot be overwritten by an earlier incarnation's write.
type Fencer interface {
	Fence() error
}

// rebuild fences the node's storage, constructs a fresh actor, runs
// Recover as one drain, and then calls the recovery hook.
func (n *node) rebuild(ctx context.Context) error {
	n.cause = Cause{Kind: CauseRecover}
	var err error
	if f, ok := n.spec.Store.(Fencer); ok {
		err = f.Fence()
	}
	var actor core.Actor
	if err == nil {
		actor, err = n.spec.Factory(n.env())
	}
	if err == nil {
		err = actor.Recover()
	}
	if err == nil {
		err = n.commit()
	}
	if h := n.rt.deps.Recovery; err == nil && h != nil {
		err = h.Recovered(ctx, n.spec.ID, n.spec.Store, actor)
	}
	if err != nil {
		n.group.Abort()
		n.discardTimers()
		return fmt.Errorf("runtime: %s recover: %w", n.spec.ID, err)
	}
	n.actor = actor
	if n.starts > 0 {
		n.rt.record(&Observation{Event: core.Event{Kind: core.EvRestart, Node: n.spec.ID}, At: n.rt.deps.Time.Now(), Cause: n.cause})
	}
	n.starts++
	return nil
}

// backoffDefaults are used when Config leaves them zero.
const (
	defaultRebuildBackoff    = 100 * time.Millisecond
	defaultRebuildBackoffCap = 5 * time.Second
)
