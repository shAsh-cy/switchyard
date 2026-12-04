package sim

import (
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/groupcommit"
)

// Grouped execution (docs/adr/0018-simulate-group-commit.md). When the
// profile groups, a message or timer for a protocol node waits in the
// node's input queue, and the first input of a group schedules the group's
// commit. The commit runs up to Profile.GroupMax waiting inputs through the
// actor and writes their merged batch as one record with
// internal/groupcommit, the code the production runtime batches with. The
// actor's messages, timers, and direct observations leave only once that
// record is durable; a crash drops all of them.

// groupArm is a timer armed during a group.
type groupArm struct {
	d core.Duration
	t core.Timer
}

// nodeGroup is the group commit of one node.
type nodeGroup = groupcommit.Group[core.Event, groupArm]

// groupState is the grouping state of one node. Its adapters are the
// core.Network, core.Clock, and core.Observer the node's actors see, and
// live inside the node so that handing them out does not allocate.
type groupState struct {
	g *nodeGroup
	// inbox holds the inputs waiting for the next group, in arrival order.
	inbox []item
	// causes holds, for each step of the open group, the Seq of the event
	// the step handles: its Deliver or Timer event, or the cause of a
	// Recover.
	causes []uint64
	// scheduled reports that a drain of the current epoch is queued.
	scheduled bool
	net       groupNet
	clock     groupClock
	obs       groupObserver
	stage     groupStager
	release   groupRelease
}

// initGroups gives every protocol node a group commit over its store when
// the profile groups.
func (s *engine) initGroups() {
	if !s.prof.Grouped() {
		return
	}
	for i := 1; i < s.nNodes; i++ {
		n := &s.nodes[i]
		gs := &n.grp
		gs.stage = groupStager{s: s}
		gs.g = groupcommit.New[core.Event, groupArm](n.storage(), &gs.stage, s.cfg.Mut)
		gs.stage.g = gs.g
		gs.net = groupNet{g: gs.g}
		gs.clock = groupClock{g: gs.g, real: &n.clock}
		gs.obs = groupObserver{g: gs.g}
		gs.release = groupRelease{s: s, n: n}
	}
}

// grouped reports whether node n runs in groups.
func (n *node) grouped() bool { return n.grp.g != nil }

// groupEnv replaces the parts of env that a group buffers.
func (n *node) groupEnv(env *core.Env) {
	env.Store = n.grp.g
	env.Net = &n.grp.net
	env.Clock = &n.grp.clock
	env.Observer = &n.grp.obs
}

// enqueue adds an input for node n, which runs in groups, and schedules a
// drain if none is queued.
func (s *engine) enqueue(n *node, it *item) {
	n.grp.inbox = append(n.grp.inbox, *it)
	if !n.grp.scheduled {
		s.scheduleDrain(n)
	}
}

// scheduleDrain queues the commit of n's next group after a delay drawn
// from [0, GroupWindow].
func (s *engine) scheduleDrain(n *node) {
	d := drawDuration(&s.rng.Group, 0, s.prof.GroupWindow)
	it := item{at: s.nowG.Add(d), kind: itemDrain, node: n.id, epoch: n.epoch, cause: s.seq}
	s.schedule(&it)
	n.grp.scheduled = true
}

// drainEvent runs one group: up to GroupMax waiting inputs, then the commit.
// A drain queued before a crash is stale and does nothing.
func (s *engine) drainEvent(it *item) {
	n := &s.nodes[it.node]
	if !n.up || it.epoch != n.epoch {
		return
	}
	gs := &n.grp
	gs.scheduled = false
	k := min(len(gs.inbox), int(s.prof.GroupMax))
	gs.causes = gs.causes[:0]
	for i := range k {
		if err := s.groupStep(n, &gs.inbox[i]); err != nil {
			gs.g.Abort()
			s.afterStep(n, err)
			return
		}
	}
	rest := copy(gs.inbox, gs.inbox[k:])
	clear(gs.inbox[rest:])
	gs.inbox = gs.inbox[:rest]
	s.commitGroup(n)
	if n.up && len(gs.inbox) > 0 && !gs.scheduled {
		s.scheduleDrain(n)
	}
}

// groupStep hands one waiting input to n's actor as the next step of the
// open group.
func (s *engine) groupStep(n *node, in *item) error {
	var ev *core.Event
	if in.kind == itemTimer {
		ev = s.newEvent(core.EvTimer, n.id)
		ev.Txn = in.timer.Txn
		ev.Result = core.Result(in.timer.Kind)
	} else {
		ev = s.msgEvent(core.EvDeliver, n.id, in.peer, &in.msg)
		ev.Flags = in.flags
	}
	s.emit(ev, in.cause)
	s.cause = s.seq
	n.grp.g.Step()
	n.grp.causes = append(n.grp.causes, s.seq)
	if in.kind == itemTimer {
		return n.actor.Fire(in.timer)
	}
	return n.actor.Handle(&in.msg)
}

// recoverGrouped runs Recover on n's new actor as a group of one step, so
// that what it re-sends leaves only after its own commit.
func (s *engine) recoverGrouped(n *node) {
	gs := &n.grp
	gs.g.Step()
	gs.causes = append(gs.causes[:0], s.cause)
	if err := n.actor.Recover(); err != nil {
		gs.g.Abort()
		s.afterStep(n, err)
		return
	}
	s.commitGroup(n)
}

// commitGroup commits n's open group. A storage crash in the commit is a
// crash of the node, which drops every effect of the group.
func (s *engine) commitGroup(n *node) {
	err := n.grp.g.Commit(&n.grp.release)
	s.afterStep(n, err)
}

// dropInbox discards the inputs waiting at n when it crashes. Each waiting
// message gets a Drop event, as a message to a down node does.
func (s *engine) dropInbox(n *node) {
	gs := &n.grp
	for i := range gs.inbox {
		it := &gs.inbox[i]
		if it.kind == itemDeliver {
			s.emit(s.msgEvent(core.EvDrop, n.id, it.peer, &it.msg), it.cause)
		}
	}
	clear(gs.inbox)
	gs.inbox = gs.inbox[:0]
	gs.scheduled = false
	gs.g.Abort()
}

// waiting returns the number of messages waiting in group inboxes.
func (s *engine) waiting() int {
	w := 0
	for i := 1; i < s.nNodes; i++ {
		for j := range s.nodes[i].grp.inbox {
			if s.nodes[i].grp.inbox[j].kind == itemDeliver {
				w++
			}
		}
	}
	return w
}

// groupNet buffers an actor's messages in its group.
type groupNet struct{ g *nodeGroup }

// Send implements core.Network.
func (n *groupNet) Send(m *core.Message) { n.g.Send(m) }

// groupClock reads the node's clock and buffers the timers an actor arms.
type groupClock struct {
	g    *nodeGroup
	real *nodeClock
}

// Now implements core.Clock.
func (c *groupClock) Now() core.Time { return c.real.Now() }

// Arm implements core.Clock.
func (c *groupClock) Arm(d core.Duration, t core.Timer) { c.g.Arm(groupArm{d: d, t: t}) }

// groupObserver buffers an actor's direct observations in its group.
type groupObserver struct{ g *nodeGroup }

// Observe implements core.Observer.
func (o *groupObserver) Observe(e *core.Event) { o.g.Observe(*e) }

// groupStager carries the events an actor stages with Batch.Emit in the
// group's merged batch, stamped with the input of the step that staged
// them. The write-ahead log publishes them if and only if the merged
// record becomes durable, whatever the outcome Update reports (ADR 0013).
type groupStager struct {
	s *engine
	g *nodeGroup
}

// Observe implements core.Observer.
func (st *groupStager) Observe(e *core.Event) {
	e.Cause = st.s.cause
	st.g.Stage(e)
}

// groupRelease releases a committed group's effects into the simulation,
// each with the input of the step that produced it as its cause.
type groupRelease struct {
	s *engine
	n *node
}

// Observe implements groupcommit.Releaser.
func (r *groupRelease) Observe(step int, e *core.Event) { r.s.emit(e, r.n.grp.causes[step]) }

// Send implements groupcommit.Releaser.
func (r *groupRelease) Send(step int, m *core.Message) {
	r.s.cause = r.n.grp.causes[step]
	r.s.send(r.n.id, m)
}

// Arm implements groupcommit.Releaser.
func (r *groupRelease) Arm(step int, a *groupArm) {
	r.s.cause = r.n.grp.causes[step]
	r.n.clock.Arm(a.d, a.t)
}
