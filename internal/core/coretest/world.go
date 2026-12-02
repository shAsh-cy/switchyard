package coretest

import (
	"errors"
	"fmt"
	"slices"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/memstore"
)

// Errors returned by World.
var (
	// ErrNoTimer reports that no pending timer matches a FireTimer request.
	ErrNoTimer = errors.New("coretest: no matching pending timer")
	// ErrNotQuiet reports that the message queue did not drain within the
	// step limit.
	ErrNotQuiet = errors.New("coretest: message queue did not drain")
	// ErrNodeDown reports an operation on a node that is not running.
	ErrNodeDown = errors.New("coretest: node is down")
)

// maxSteps bounds World.Run so that a livelock fails a test instead of
// hanging it.
const maxSteps = 100_000

// Roles supplies the actor constructors for a World.
type Roles struct {
	PSP    core.Factory
	Switch core.Factory
	Bank   core.Factory
}

// Match selects messages for a fault. A zero field matches anything.
type Match struct {
	Kind core.MsgKind
	Txn  core.TxnID
	To   core.NodeID // zero matches any receiver, including the client
}

func (m Match) matches(msg *core.Message) bool {
	return (m.Kind == core.MsgNone || m.Kind == msg.Kind) &&
		(m.Txn == 0 || m.Txn == msg.Txn) &&
		(m.To == core.NodeClient || m.To == msg.To)
}

// Fault is what the World's network does to a matching message.
type Fault uint8

// Faults.
const (
	// FaultDrop loses the message.
	FaultDrop Fault = iota + 1
	// FaultDuplicate delivers the message twice.
	FaultDuplicate
	// FaultDelay holds the message until Release.
	FaultDelay
)

type rule struct {
	match     Match
	fault     Fault
	remaining int
}

type pendingTimer struct {
	at    core.Time
	seq   uint64
	node  core.NodeID
	timer core.Timer
}

type worldNode struct {
	actor   core.Actor
	store   *Store
	factory core.Factory
	up      bool
}

// World wires a PSP, a switch, and banks over a FIFO in-memory network with
// manual time. Tests control faults per message and fire timers explicitly
// or by advancing time. Everything is deterministic: the same calls produce
// the same deliveries in the same order.
type World struct {
	nodes  [core.MaxNodes]*worldNode
	queue  []core.Message
	held   []core.Message
	timers []pendingTimer
	rules  []rule
	// Client receives every message sent to core.NodeClient, in order.
	Client []core.Message
	// Sent logs every message any actor sent, before faults apply.
	Sent []core.Message
	// Obs records every event the actors observe.
	Obs Observer
	// Crashed lists nodes, in order, that crashed because a step failed.
	Crashed  []core.NodeID
	ids      IDs
	rand     Rand
	config   core.Config
	genesis  core.Genesis
	now      core.Time
	timerSeq uint64
	clientID core.MsgID
	banks    int
}

// NewWorld starts a PSP, a switch, and banks banks, each on fresh in-memory
// storage, and recovers each (banks post their genesis balances).
func NewWorld(roles Roles, banks int, genesis core.Genesis) (*World, error) {
	w := &World{config: core.DefaultConfig(), genesis: genesis, banks: banks}
	w.nodes[core.NodePSP] = &worldNode{factory: roles.PSP}
	w.nodes[core.NodeSwitch] = &worldNode{factory: roles.Switch}
	for i := 0; i < banks; i++ {
		w.nodes[core.BankNode(i)] = &worldNode{factory: roles.Bank}
	}
	for id, n := range w.nodes {
		if n == nil {
			continue
		}
		n.store = NewStore(memstore.New())
		n.store.Obs = &w.Obs
		if err := w.Restart(core.NodeID(id)); err != nil {
			return nil, err
		}
	}
	return w, nil
}

// Now returns the current virtual time.
func (w *World) Now() core.Time { return w.now }

// Actor returns the running actor of node id, or nil if it is down.
func (w *World) Actor(id core.NodeID) core.Actor {
	if n := w.nodes[id]; n != nil && n.up {
		return n.actor
	}
	return nil
}

// Store returns the storage of node id.
func (w *World) Store(id core.NodeID) *Store { return w.nodes[id].store }

// Restart constructs node id's actor afresh on its existing storage and
// runs Recover. Pending timers of the old incarnation are discarded.
func (w *World) Restart(id core.NodeID) error {
	n := w.nodes[id]
	w.Crash(id)
	env := core.Env{
		Node: id, Clock: &worldClock{w: w, node: id}, Rand: &w.rand, Net: w, Store: n.store,
		Observer: &w.Obs, IDs: &w.ids, Auth: NoAuth{}, Config: w.config, Genesis: w.genesis, Banks: w.banks,
	}
	a, err := n.factory(env)
	if err != nil {
		return fmt.Errorf("coretest: construct %s: %w", id, err)
	}
	n.actor, n.up = a, true
	if err := a.Recover(); err != nil {
		w.Crash(id)
		return fmt.Errorf("coretest: recover %s: %w", id, err)
	}
	return nil
}

// Crash stops node id and forgets its pending timers. Messages to it are
// dropped until Restart.
func (w *World) Crash(id core.NodeID) {
	n := w.nodes[id]
	n.actor, n.up = nil, false
	w.timers = slices.DeleteFunc(w.timers, func(t pendingTimer) bool { return t.node == id })
}

// CrashNext makes node id's next storage Update fail in mode m. The step
// then returns an error and the World marks the node crashed.
func (w *World) CrashNext(id core.NodeID, m CrashMode) { w.nodes[id].store.CrashNext(m) }

// Inject applies fault f to the next n messages that match.
func (w *World) Inject(match Match, f Fault, n int) {
	w.rules = append(w.rules, rule{match: match, fault: f, remaining: n})
}

// Release appends every delayed message to the back of the queue.
func (w *World) Release() {
	w.queue = append(w.queue, w.held...)
	w.held = nil
}

// Heal removes every fault rule and pending storage crash, releases delayed
// messages, and restarts every node that is down.
func (w *World) Heal() error {
	w.rules = nil
	w.Release()
	for id, n := range w.nodes {
		if n == nil {
			continue
		}
		n.store.CrashNext(CrashNone)
		if !n.up {
			if err := w.Restart(core.NodeID(id)); err != nil {
				return err
			}
		}
	}
	return nil
}

// Send implements core.Network for every node. The first rule that matches
// and has uses left decides the message's fate.
func (w *World) Send(m *core.Message) {
	w.Sent = append(w.Sent, *m)
	i := slices.IndexFunc(w.rules, func(r rule) bool { return r.remaining > 0 && r.match.matches(m) })
	if i < 0 {
		w.queue = append(w.queue, *m)
		return
	}
	w.rules[i].remaining--
	switch w.rules[i].fault {
	case FaultDrop:
	case FaultDuplicate:
		w.queue = append(w.queue, *m, *m)
	case FaultDelay:
		w.held = append(w.held, *m)
	}
}

// ClientPay queues a ClientPay to the PSP and returns its request ID.
func (w *World) ClientPay(key core.IdemKey, fp core.Fingerprint, amount core.Paise, payer, payee core.AccountID) core.MsgID {
	w.clientID++
	w.queue = append(w.queue, core.Message{
		ID: w.clientID, Kind: core.MsgClientPay, From: core.NodeClient, To: core.NodePSP,
		Key: key, Fingerprint: fp, Amount: amount, Payer: payer, Payee: payee,
	})
	return w.clientID
}

// ClientStatus queues a ClientStatus to the PSP and returns its request ID.
func (w *World) ClientStatus(key core.IdemKey) core.MsgID {
	w.clientID++
	w.queue = append(w.queue, core.Message{ID: w.clientID, Kind: core.MsgClientStatus, From: core.NodeClient, To: core.NodePSP, Key: key})
	return w.clientID
}

// Step delivers the message at the head of the queue. It reports false when
// the queue is empty.
func (w *World) Step() bool {
	if len(w.queue) == 0 {
		return false
	}
	m := w.queue[0]
	w.queue = w.queue[1:]
	if m.To == core.NodeClient {
		w.Client = append(w.Client, m)
		return true
	}
	n := w.nodes[m.To]
	if n == nil || !n.up {
		return true
	}
	if err := n.actor.Handle(&m); err != nil {
		w.failed(m.To)
	}
	return true
}

func (w *World) failed(id core.NodeID) {
	w.Crashed = append(w.Crashed, id)
	w.Crash(id)
}

// Run delivers queued messages until the queue is empty.
func (w *World) Run() error {
	for i := 0; i < maxSteps; i++ {
		if !w.Step() {
			return nil
		}
	}
	return ErrNotQuiet
}

// FireTimer fires the earliest pending timer of node id with the given kind
// and transaction, regardless of its due time, then runs the queue.
func (w *World) FireTimer(id core.NodeID, kind core.TimerKind, txn core.TxnID) error {
	i := slices.IndexFunc(w.timers, func(t pendingTimer) bool {
		return t.node == id && t.timer.Kind == kind && t.timer.Txn == txn
	})
	if i < 0 {
		return fmt.Errorf("%s %s txn %d: %w", id, kind, txn, ErrNoTimer)
	}
	w.fire(i)
	return w.Run()
}

// Pending reports whether node id has a pending timer of kind for txn.
func (w *World) Pending(id core.NodeID, kind core.TimerKind, txn core.TxnID) bool {
	return slices.ContainsFunc(w.timers, func(t pendingTimer) bool {
		return t.node == id && t.timer.Kind == kind && t.timer.Txn == txn
	})
}

func (w *World) fire(i int) {
	t := w.timers[i]
	w.timers = slices.Delete(w.timers, i, i+1)
	n := w.nodes[t.node]
	if !n.up {
		return
	}
	if err := n.actor.Fire(t.timer); err != nil {
		w.failed(t.node)
	}
}

// Advance runs the queue, then repeatedly moves time to the next due timer
// within d, fires it, and runs the queue again. Time ends at Now()+d.
func (w *World) Advance(d core.Duration) error {
	end := w.now.Add(d)
	for {
		if err := w.Run(); err != nil {
			return err
		}
		i := w.nextDue(end)
		if i < 0 {
			break
		}
		w.now = w.timers[i].at
		w.fire(i)
	}
	w.now = end
	return nil
}

// nextDue returns the index of the earliest timer due by end, ties broken by
// arming order, or -1.
func (w *World) nextDue(end core.Time) int {
	best := -1
	for i, t := range w.timers {
		if t.at > end {
			continue
		}
		if best < 0 || t.at < w.timers[best].at || (t.at == w.timers[best].at && t.seq < w.timers[best].seq) {
			best = i
		}
	}
	return best
}

type worldClock struct {
	w    *World
	node core.NodeID
}

func (c *worldClock) Now() core.Time { return c.w.now }

func (c *worldClock) Arm(d core.Duration, t core.Timer) {
	c.w.timerSeq++
	c.w.timers = append(c.w.timers, pendingTimer{at: c.w.now.Add(d), seq: c.w.timerSeq, node: c.node, timer: t})
}
