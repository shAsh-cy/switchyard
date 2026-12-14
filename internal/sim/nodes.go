package sim

import (
	"fmt"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// node is one simulated process: an actor incarnation, its durable store,
// its clock, and its network handle. The client (node 0) has no actor.
type node struct {
	id      core.NodeID
	factory core.Factory
	actor   core.Actor // nil while down
	store   *walStore
	plugged *pluggedStore // nil unless Config.Storage supplies the store
	clock   nodeClock
	link    nodeNet
	epoch   uint32 // incremented on every crash; stale timers carry an old epoch
	up      bool
	grp     groupState // grouped execution; unused unless the profile groups
}

// txnCounter allocates dense TxnIDs from 1. It lives in the simulator, not
// in the PSP, so it survives PSP restarts.
type txnCounter struct{ last core.TxnID }

// NextTxn implements core.IDSource.
func (c *txnCounter) NextTxn() core.TxnID {
	c.last++
	return c.last
}

// noAuth is the no-op core.Authenticator of the simulator.
type noAuth struct{}

// Seal implements core.Authenticator.
func (noAuth) Seal(*core.Message) {}

// Verify implements core.Authenticator.
func (noAuth) Verify(*core.Message) error { return nil }

// env assembles the core.Env of node n.
func (s *engine) env(n *node) core.Env {
	env := core.Env{
		Node:     n.id,
		Clock:    &n.clock,
		Rand:     &s.rng.Actors[n.id],
		Net:      &n.link,
		Store:    n.storage(),
		Observer: s,
		IDs:      &s.ids,
		Auth:     noAuth{},
		Mut:      s.cfg.Mut,
		Config:   s.protocol,
		Genesis:  s.genesis,
		Banks:    s.cfg.Banks,
	}
	if n.grouped() {
		n.groupEnv(&env)
	}
	return env
}

// scheduleTimer implements timerScheduler. The timer carries the node's
// current epoch so that a crash invalidates it.
func (s *engine) scheduleTimer(id core.NodeID, at core.Time, localTarget core.Time, t core.Timer) {
	it := item{
		at: at, kind: itemTimer, node: id, timer: t, aux: int64(localTarget),
		epoch: s.nodes[id].epoch, cause: s.cause,
	}
	s.schedule(&it)
}

// fireTimer delivers a timer to its actor unless the incarnation that armed
// it has crashed. A timer whose local deadline moved later through a
// backward clock jump is re-queued.
func (s *engine) fireTimer(it *item) {
	n := &s.nodes[it.node]
	if !n.up || it.epoch != n.epoch {
		return
	}
	target := core.Time(it.aux)
	if n.clock.Now() < target {
		it.at = n.clock.dueAt(s.nowG, target)
		s.schedule(it)
		return
	}
	if n.grouped() {
		s.enqueue(n, it)
		return
	}
	ev := s.newEvent(core.EvTimer, it.node)
	ev.Txn = it.timer.Txn
	ev.Result = core.Result(it.timer.Kind)
	s.emit(ev, it.cause)
	s.cause = s.seq
	err := n.actor.Fire(it.timer)
	s.afterStep(n, err)
}

// retimeTimers recomputes the global due time of every pending timer of
// node id after its clock jumped.
func (s *engine) retimeTimers(id core.NodeID) {
	n := &s.nodes[id]
	for i := range s.q.items {
		it := &s.q.items[i]
		if it.kind == itemTimer && it.node == id && it.epoch == n.epoch {
			it.at = n.clock.dueAt(s.nowG, core.Time(it.aux))
		}
	}
	s.q.fix()
}

// afterStep treats a failed step, or a step whose storage crashed, as a
// crash of the node.
func (s *engine) afterStep(n *node, err error) {
	if err == nil && !n.store.dead {
		return
	}
	if n.plugged != nil && n.plugged.err != nil {
		s.fail(fmt.Errorf("sim: storage of %s: %w", n.id, n.plugged.err))
		return
	}
	var flags uint8
	switch n.store.takeCrash() {
	case crashTorn:
		flags = core.FlagMidStep | core.FlagTorn
	case crashBefore, crashAfter:
		flags = core.FlagMidStep
	case crashLate:
		flags = core.FlagMidStep
		s.scheduleLate(n)
	case crashNone:
	}
	s.crash(n, flags)
}

// crash takes node n down: its actor, timers, and the rest of its current
// step are discarded, and a restart is scheduled.
func (s *engine) crash(n *node, flags uint8) {
	n.up = false
	n.actor = nil
	n.epoch++
	s.setView(n.id, nil)
	ev := s.newEvent(core.EvCrash, n.id)
	ev.Flags = flags
	s.emit(ev, s.cause)
	crashSeq := s.seq
	if n.grouped() {
		s.dropInbox(n)
	}
	it := item{
		at: s.nowG.Add(s.downtime()), kind: itemRestart, node: n.id,
		epoch: n.epoch, cause: crashSeq,
	}
	s.schedule(&it)
}

// downtime draws how long a crashed node stays down. Outside the fault
// phase nodes come back after the minimum downtime.
func (s *engine) downtime() core.Duration {
	lo, hi := s.prof.DowntimeMin, s.prof.DowntimeMax
	if lo == 0 {
		lo = downtimeMin
	}
	if !s.faultsOn || hi < lo {
		return lo
	}
	return drawDuration(&s.rng.NodeFaults, lo, hi)
}

// restartEvent restarts a node unless that crash was already repaired.
func (s *engine) restartEvent(it *item) {
	n := &s.nodes[it.node]
	if n.up || it.epoch != n.epoch {
		return
	}
	s.cause = it.cause
	s.restart(n)
}

// restart recovers node n from its storage with a fresh actor. A Recover
// error is a crash; a construction or storage error ends the run.
func (s *engine) restart(n *node) {
	ev := s.newEvent(core.EvRestart, n.id)
	s.emit(ev, s.cause)
	s.cause = s.seq
	if err := s.start(n); err != nil {
		s.fail(err)
		return
	}
	s.recoverActor(n)
}

// recoverActor runs Recover on n's new actor, as a group of one step when
// n runs in groups.
func (s *engine) recoverActor(n *node) {
	if n.grouped() {
		s.recoverGrouped(n)
		return
	}
	s.afterStep(n, n.actor.Recover())
}

// start recovers n's store and constructs a new actor incarnation.
func (s *engine) start(n *node) error {
	if err := n.store.recover(); err != nil {
		return fmt.Errorf("sim: recover storage of %s: %w", n.id, err)
	}
	if n.plugged != nil && n.plugged.err != nil {
		return fmt.Errorf("sim: storage of %s: %w", n.id, n.plugged.err)
	}
	a, err := n.factory(s.env(n))
	if err != nil {
		return fmt.Errorf("sim: construct %s: %w", n.id, err)
	}
	if a == nil {
		return fmt.Errorf("sim: construct %s: nil actor: %w", n.id, ErrConfig)
	}
	n.actor = a
	n.up = true
	s.setView(n.id, a)
	return nil
}

// setView points the auditors' view of node id at a, or at nothing.
func (s *engine) setView(id core.NodeID, a core.Actor) {
	switch {
	case id == core.NodePSP:
		v, _ := a.(core.PSPView)
		s.views.PSP = v
	case id == core.NodeSwitch:
		v, _ := a.(core.SwitchView)
		s.views.Switch = v
	case id.IsBank():
		v, _ := a.(core.BankView)
		s.views.Banks[id-core.FirstBank] = v
	}
}

// fail ends the run with err.
func (s *engine) fail(err error) {
	if s.err == nil {
		s.err = err
	}
	s.done = true
}

// storage returns the store the actors of n use.
func (n *node) storage() core.Storage {
	if n.plugged != nil {
		return n.plugged
	}
	return n.store
}

// pluggedStore adapts a store from Config.Storage to the simulator. It
// draws storage faults from the same stream as the WAL store, but supports
// only crashes before the write: on a fault it calls nothing and reports
// core.ErrCrashed. After a successful Update it publishes the batch's
// staged events, as the WAL store does. The node's WAL store, which stays
// empty, carries the crash state that the rest of the simulator reads.
type pluggedStore struct {
	inner  core.Storage
	state  *walStore
	faults walFaults
	obs    core.Observer
	err    error // a failure of inner, which ends the run
}

// plugStores replaces the store of every protocol node with one from
// Config.Storage, if it is set. The client keeps its empty WAL store.
func (s *engine) plugStores() error {
	if s.cfg.Storage == nil {
		return nil
	}
	for i := 1; i < s.nNodes; i++ {
		n := &s.nodes[i]
		inner, err := s.cfg.Storage(n.id)
		if err != nil {
			return fmt.Errorf("sim: storage of %s: %w", n.id, err)
		}
		if inner == nil {
			return fmt.Errorf("sim: storage of %s: nil store: %w", n.id, ErrConfig)
		}
		n.store = newWALStore(nil, s.cfg.Mut, nil)
		n.plugged = &pluggedStore{inner: inner, state: n.store, faults: &s.storage, obs: s}
		s.stores[i] = n.plugged
	}
	return nil
}

// Update implements core.Storage.
func (p *pluggedStore) Update(b *core.Batch) error {
	if p.state.dead {
		return core.ErrCrashed
	}
	if b.Len() == 0 {
		return nil
	}
	if p.faults.draw(0).mode != crashNone {
		p.state.dead, p.state.crash = true, crashBefore
		return core.ErrCrashed
	}
	if err := p.inner.Update(b); err != nil {
		p.err = err
		p.state.dead = true
		return core.ErrCrashed
	}
	b.Publish(p.obs)
	return nil
}

// Load implements core.Storage.
func (p *pluggedStore) Load(visit func(k core.Key, v []byte) error) error {
	return p.inner.Load(visit)
}

// Prune implements core.Storage. The simulator injects no fault into it.
func (p *pluggedStore) Prune() error {
	if p.state.dead {
		return core.ErrCrashed
	}
	if err := p.inner.Prune(); err != nil {
		p.err = err
		p.state.dead = true
		return core.ErrCrashed
	}
	return nil
}

// Journal implements core.Storage.
func (p *pluggedStore) Journal(visit func(seq uint64, rec []byte) error) error {
	return p.inner.Journal(visit)
}
