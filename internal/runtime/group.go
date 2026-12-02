package runtime

import (
	"time"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// armed is a timer requested during a drain.
type armed struct {
	after time.Duration
	timer core.Timer
}

// effects buffers everything an actor emits during one drain. Nothing in it
// leaves the actor until the drain's merged batch is durable.
type effects struct {
	sends  []core.Message
	arms   []armed
	events []Observation
}

func (fx *effects) reset() {
	fx.sends = fx.sends[:0]
	fx.arms = fx.arms[:0]
	fx.events = fx.events[:0]
}

// bufferedNet is the core.Network of an actor: it copies each message into
// the drain's effects.
type bufferedNet struct{ fx *effects }

func (n *bufferedNet) Send(m *core.Message) { n.fx.sends = append(n.fx.sends, *m) }

// groupStore is the core.Storage an actor sees. Update appends the batch to
// the drain's merged batch instead of writing it; flush writes the merged
// batch with one Update on the real store. Load and Journal read the real
// store, which is only done by Recover at the start of a drain, when the
// merged batch is empty.
type groupStore struct {
	real   core.Storage
	merged core.Batch
	// staged receives the events each batch staged with Batch.Emit. It is
	// the drain's buffered observer, so the events are released after the
	// merged commit and dropped with the drain if the commit fails
	// (ADR 0013).
	staged core.Observer
}

// Update merges b into the pending batch and moves its staged events into
// the drain's buffered effects, in step order. It never fails: failure is
// reported by flush, for the whole drain.
func (g *groupStore) Update(b *core.Batch) error {
	b.Publish(g.staged)
	for i := 0; i < b.Len(); i++ {
		op := b.Op(i)
		switch op.Kind {
		case core.OpPut:
			g.merged.Put(op.Key, op.Value)
		case core.OpDelete:
			g.merged.Delete(op.Key)
		case core.OpAppend:
			g.merged.Append(op.Value)
		}
	}
	return nil
}

func (g *groupStore) Load(visit func(k core.Key, v []byte) error) error {
	return g.real.Load(visit)
}

func (g *groupStore) Journal(visit func(seq uint64, rec []byte) error) error {
	return g.real.Journal(visit)
}

// flush writes the merged batch, if any, and empties it.
func (g *groupStore) flush() error {
	defer g.merged.Reset()
	if g.merged.Len() == 0 {
		return nil
	}
	return g.real.Update(&g.merged)
}

func (g *groupStore) discard() { g.merged.Reset() }
