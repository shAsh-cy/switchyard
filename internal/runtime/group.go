package runtime

import (
	"time"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/groupcommit"
)

// armed is a timer requested during a drain.
type armed struct {
	after time.Duration
	timer core.Timer
}

// group is the group commit of one drain (internal/groupcommit): the
// actor's Storage and Network, and the buffer of its observations and
// timers.
type group = groupcommit.Group[Observation, armed]

// groupNet is the core.Network of an actor. It notes the transaction of
// every message for stage timings and buffers the message in the group.
type groupNet struct{ n *node }

func (g groupNet) Send(m *core.Message) {
	if g.n.rt.deps.Timings != nil {
		g.n.sent = append(g.n.sent, m.Txn)
	}
	g.n.group.Send(m)
}

// commitStore is the real Storage as the group sees it. It times the
// group's one write and, once the write has succeeded, records the drain's
// stage timings, before the group releases any effect, so that a reader
// woken by a released observation finds them.
type commitStore struct {
	core.Storage
	n *node
}

func (s commitStore) Update(b *core.Batch) error {
	start := time.Now()
	if err := s.Storage.Update(b); err != nil {
		return err
	}
	end := time.Now()
	s.n.recordStages(end.Sub(start), end)
	return nil
}

// Observe implements groupcommit.Releaser: it records a committed
// observation.
func (n *node) Observe(_ int, o *Observation) { n.rt.record(o) }

// Send implements groupcommit.Releaser: it hands a committed message to the
// transport.
func (n *node) Send(_ int, m *core.Message) { n.rt.transport.send(m) }

// Arm implements groupcommit.Releaser: it schedules a committed timer for
// the current incarnation of the actor.
func (n *node) Arm(_ int, a *armed) {
	gen := n.box.generation()
	t := a.timer
	n.rt.deps.Time.AfterFunc(a.after, func() { n.postTimer(gen, t) })
}
