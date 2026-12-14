// Package groupcommit runs several steps of one actor as a single commit.
//
// A Group stands between an actor and its environment for the length of a
// group of steps. Every Storage.Update the actor makes is merged into one
// pending batch and returns nil at once; every message it sends, every
// timer it arms, and every event it observes directly is buffered, in step
// order. Commit writes the merged batch with one Update on the real store
// and, only if that succeeds, releases the buffered effects: observations,
// then messages, then timers. If the write fails, or the caller abandons
// the group with Abort, every buffered effect is dropped, so no effect of
// any step in the group leaves the actor unless the whole group is durable.
//
// Merging is invisible to the actors because they never read storage on
// the hot path (ADR 0004): each step sees the in-memory state the previous
// step left, and a later Put of a key overrides an earlier one, so the
// durable result equals applying the steps' batches one after another.
//
// Events an actor stages with Batch.Emit (ADR 0013) follow the batch: they
// go to the staged observer given to New in step order, or, when it is nil,
// they are carried in the merged batch, so that the real store publishes
// them if and only if the merged batch becomes durable.
//
// The package is deterministic (docs/adr/0009-detlint-scope.md): it has no
// clock, no randomness, and no concurrency. The production runtime and the
// simulator both use it (docs/adr/0018-simulate-group-commit.md).
package groupcommit

import (
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/mutation"
)

// Releaser receives a committed group's effects. step is the index of the
// step that produced the effect, counted from 0 in the order of Step calls.
// The pointers are valid only during the call.
type Releaser[O, A any] interface {
	Observe(step int, o *O)
	Send(step int, m *core.Message)
	Arm(step int, a *A)
}

// entry is one buffered effect and the step that produced it.
type entry[T any] struct {
	v    T
	step int
}

// Group buffers the storage writes and effects of a group of steps. O is
// the type of a buffered observation and A that of an armed timer; both are
// chosen by the environment. The zero value is not usable; call New.
type Group[O, A any] struct {
	real   core.Storage
	staged core.Observer
	mut    mutation.Set
	merged core.Batch
	obs    []entry[O]
	sends  []entry[core.Message]
	arms   []entry[A]
	step   int
	steps  int
	// prune is set when a step asked the store to prune; the real store
	// prunes after the group's write.
	prune bool
}

// New returns an empty group that commits to store. staged receives the
// events each batch staged with Batch.Emit, in step order, when Update
// merges the batch; when staged is nil the events are carried in the merged
// batch instead. mut selects injected bugs (M17).
func New[O, A any](store core.Storage, staged core.Observer, mut mutation.Set) *Group[O, A] {
	return &Group[O, A]{real: store, staged: staged, mut: mut, step: -1}
}

// Step starts the next step of the group and returns its index. Effects
// buffered until the next Step belong to it.
func (g *Group[O, A]) Step() int {
	g.step++
	g.steps = g.step + 1
	return g.step
}

// Steps returns the number of steps started since the last Commit or Abort.
func (g *Group[O, A]) Steps() int { return g.steps }

// Update implements core.Storage. It merges b into the pending batch and
// never fails: failure is reported by Commit, for the whole group.
func (g *Group[O, A]) Update(b *core.Batch) error {
	if g.staged != nil {
		b.Publish(g.staged)
	} else {
		b.Publish(stager{&g.merged})
	}
	for i := range b.Len() {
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

// Load implements core.Storage by reading the real store. Actors read
// storage only in Recover, before they have written anything.
func (g *Group[O, A]) Load(visit func(k core.Key, v []byte) error) error {
	return g.real.Load(visit)
}

// Journal implements core.Storage by reading the real store.
func (g *Group[O, A]) Journal(visit func(seq uint64, rec []byte) error) error {
	return g.real.Journal(visit)
}

// Prune implements core.Storage. The real store prunes once the group's
// write has succeeded, so that it gives back what the group's deletes
// freed; a group that fails or is abandoned prunes nothing.
func (g *Group[O, A]) Prune() error {
	g.prune = true
	return nil
}

// Stage carries a copy of e in the merged batch, to be published by the
// real store if and only if the group becomes durable. A staged observer
// given to New may call it after adjusting the event.
func (g *Group[O, A]) Stage(e *core.Event) { g.merged.Emit(e) }

// Send implements core.Network: it buffers a copy of m.
func (g *Group[O, A]) Send(m *core.Message) {
	g.sends = append(g.sends, entry[core.Message]{v: *m, step: g.current()})
}

// Observe buffers the observation o.
func (g *Group[O, A]) Observe(o O) { g.obs = append(g.obs, entry[O]{v: o, step: g.current()}) }

// Arm buffers the armed timer a.
func (g *Group[O, A]) Arm(a A) { g.arms = append(g.arms, entry[A]{v: a, step: g.current()}) }

// current is the index of the step being run; effects buffered before the
// first Step belong to step 0.
func (g *Group[O, A]) current() int { return max(g.step, 0) }

// Pending reports whether the group has a write to commit.
func (g *Group[O, A]) Pending() bool { return g.merged.Len() > 0 }

// Commit writes the merged batch with one Update on the real store, if it
// holds any operation, prunes the real store if a step asked for it, and
// then releases the buffered effects to r:
// observations, then messages, then timers, each in step order. If Update
// fails, every buffered effect is dropped and its error is returned
// unwrapped, so that callers can test it with errors.Is. Either way the
// group is empty afterwards. Mutation M17 sends the messages before the
// write, so that a failed write no longer holds them back.
func (g *Group[O, A]) Commit(r Releaser[O, A]) error {
	defer g.reset()
	if g.mut.Has(mutation.M17) {
		g.releaseSends(r)
	}
	if g.merged.Len() > 0 {
		if err := g.real.Update(&g.merged); err != nil {
			return err
		}
	}
	if g.prune {
		if err := g.real.Prune(); err != nil {
			return err
		}
	}
	for i := range g.obs {
		r.Observe(g.obs[i].step, &g.obs[i].v)
	}
	g.releaseSends(r)
	for i := range g.arms {
		r.Arm(g.arms[i].step, &g.arms[i].v)
	}
	return nil
}

// releaseSends releases the buffered messages, once.
func (g *Group[O, A]) releaseSends(r Releaser[O, A]) {
	for i := range g.sends {
		r.Send(g.sends[i].step, &g.sends[i].v)
	}
	g.sends = g.sends[:0]
}

// Abort drops the pending batch and every buffered effect, as a crash
// before the commit would.
func (g *Group[O, A]) Abort() { g.reset() }

func (g *Group[O, A]) reset() {
	g.merged.Reset()
	// Clear before truncating, so that buffered values do not keep what
	// they point to alive.
	clear(g.obs)
	clear(g.arms)
	g.obs = g.obs[:0]
	g.sends = g.sends[:0]
	g.arms = g.arms[:0]
	g.step = -1
	g.steps = 0
	g.prune = false
}

// stager carries staged events in a batch.
type stager struct{ b *core.Batch }

// Observe implements core.Observer.
func (s stager) Observe(e *core.Event) { s.b.Emit(e) }
