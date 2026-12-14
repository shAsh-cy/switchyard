package groupcommit_test

import (
	"errors"
	"fmt"
	"slices"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/mutation"
	"github.com/shAsh-cy/switchyard/internal/groupcommit"
	"github.com/shAsh-cy/switchyard/internal/memstore"
)

// arm is the timer type the tests buffer.
type arm struct {
	after core.Duration
	timer core.Timer
}

type group = groupcommit.Group[string, arm]

// released records what a group released, in order.
type released struct{ log []string }

func (r *released) Observe(step int, o *string) { r.add("obs", step, *o) }
func (r *released) Send(step int, m *core.Message) {
	r.add("send", step, m.Kind.String())
}
func (r *released) Arm(step int, a *arm) { r.add("arm", step, a.timer.Kind.String()) }

func (r *released) add(kind string, step int, what string) {
	r.log = append(r.log, fmt.Sprintf("%s %d %s", kind, step, what))
}

// failing is a store whose every Update fails, after counting it.
type failing struct {
	memstore.Store
	updates int
}

var errDown = errors.New("store down")

func (f *failing) Update(*core.Batch) error {
	f.updates++
	return errDown
}

// counting counts Updates on a memory store.
type counting struct {
	*memstore.Store
	updates int
}

func (c *counting) Update(b *core.Batch) error {
	c.updates++
	return c.Store.Update(b)
}

func key(id uint64) core.Key { return core.Key{Space: core.SpaceTxn, ID: id} }

// write runs one step that puts and deletes keys, appends a journal record,
// stages an event, and produces one effect of each kind.
func write(t *testing.T, g *group, step int, put []uint64, del []uint64) {
	t.Helper()
	if got := g.Step(); got != step {
		t.Fatalf("Step = %d, want %d", got, step)
	}
	var b core.Batch
	for _, id := range put {
		b.Put(key(id), []byte{byte(step), byte(id)})
	}
	for _, id := range del {
		b.Delete(key(id))
	}
	b.Append([]byte{byte(step)})
	b.Emit(&core.Event{Kind: core.EvTransition, Txn: core.TxnID(step + 1)})
	if err := g.Update(&b); err != nil {
		t.Fatal(err)
	}
	g.Observe("ignored")
	g.Send(&core.Message{Kind: core.MsgPay})
	g.Arm(arm{after: core.Second, timer: core.Timer{Kind: core.TimerRetry}})
}

func dump(t *testing.T, s core.Storage) []string {
	t.Helper()
	var out []string
	err := s.Load(func(k core.Key, v []byte) error {
		out = append(out, fmt.Sprintf("%d/%d=%v", k.Space, k.ID, v))
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	err = s.Journal(func(seq uint64, rec []byte) error {
		out = append(out, fmt.Sprintf("journal %d=%v", seq, rec))
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// TestCommitEqualsSequentialSteps checks that one merged commit leaves the
// store as the steps' batches applied one after another would.
func TestCommitEqualsSequentialSteps(t *testing.T) {
	st := &counting{Store: memstore.New()}
	g := groupcommit.New[string, arm](st, nil, mutation.Set{})
	write(t, g, 0, []uint64{1, 2}, nil)
	write(t, g, 1, []uint64{2, 3}, []uint64{1})
	if !g.Pending() || g.Steps() != 2 {
		t.Fatalf("Pending %v, Steps %d", g.Pending(), g.Steps())
	}
	if err := g.Commit(&released{}); err != nil {
		t.Fatal(err)
	}
	if st.updates != 1 {
		t.Fatalf("%d Updates, want 1", st.updates)
	}

	seq := memstore.New()
	for step, ops := range []struct{ put, del []uint64 }{{[]uint64{1, 2}, nil}, {[]uint64{2, 3}, []uint64{1}}} {
		var b core.Batch
		for _, id := range ops.put {
			b.Put(key(id), []byte{byte(step), byte(id)})
		}
		for _, id := range ops.del {
			b.Delete(key(id))
		}
		b.Append([]byte{byte(step)})
		if err := seq.Update(&b); err != nil {
			t.Fatal(err)
		}
	}
	if got, want := dump(t, st), dump(t, seq); !slices.Equal(got, want) {
		t.Fatalf("grouped %v, sequential %v", got, want)
	}
	if g.Pending() || g.Steps() != 0 {
		t.Fatal("group not empty after Commit")
	}
}

// TestCommitReleasesInOrder checks that effects leave only after the write,
// observations first, then messages, then timers, each in step order.
func TestCommitReleasesInOrder(t *testing.T) {
	var events coreEvents
	g := groupcommit.New[string, arm](core.Publishing(memstore.New(), &events), nil, mutation.Set{})
	write(t, g, 0, []uint64{1}, nil)
	write(t, g, 1, []uint64{2}, nil)
	if len(events) != 0 {
		t.Fatal("staged events published before the commit")
	}
	var r released
	if err := g.Commit(&r); err != nil {
		t.Fatal(err)
	}
	want := []string{
		"obs 0 ignored", "obs 1 ignored",
		"send 0 Pay", "send 1 Pay",
		"arm 0 Retry", "arm 1 Retry",
	}
	if !slices.Equal(r.log, want) {
		t.Fatalf("released %v, want %v", r.log, want)
	}
	if len(events) != 2 || events[0].Txn != 1 || events[1].Txn != 2 {
		t.Fatalf("published %v, want the staged events of steps 0 and 1", events)
	}
	// A second commit with nothing buffered releases nothing.
	r.log = nil
	if err := g.Commit(&r); err != nil || len(r.log) != 0 {
		t.Fatalf("empty commit: err %v, released %v", err, r.log)
	}
}

// TestFailedCommitDropsEverything checks that a failed write releases no
// effect of any step and leaves the group empty.
func TestFailedCommitDropsEverything(t *testing.T) {
	st := &failing{}
	g := groupcommit.New[string, arm](st, nil, mutation.Set{})
	write(t, g, 0, []uint64{1}, nil)
	write(t, g, 1, []uint64{2}, nil)
	var r released
	if err := g.Commit(&r); !errors.Is(err, errDown) {
		t.Fatalf("err = %v, want %v", err, errDown)
	}
	if st.updates != 1 || len(r.log) != 0 {
		t.Fatalf("%d Updates, released %v", st.updates, r.log)
	}
	if g.Pending() || g.Steps() != 0 {
		t.Fatal("group not empty after a failed Commit")
	}
	// The next group starts from nothing.
	if err := g.Commit(&r); err != nil || len(r.log) != 0 || st.updates != 1 {
		t.Fatalf("after failure: err %v, released %v, %d Updates", err, r.log, st.updates)
	}
}

// TestAbortDropsEverything checks that Abort discards writes and effects.
func TestAbortDropsEverything(t *testing.T) {
	st := &counting{Store: memstore.New()}
	g := groupcommit.New[string, arm](st, nil, mutation.Set{})
	write(t, g, 0, []uint64{1}, nil)
	g.Abort()
	var r released
	if err := g.Commit(&r); err != nil {
		t.Fatal(err)
	}
	if st.updates != 0 || len(r.log) != 0 || len(dump(t, st)) != 0 {
		t.Fatalf("%d Updates, released %v", st.updates, r.log)
	}
}

// TestStagedObserver checks that a staged observer receives each batch's
// events when it is merged, and that it can carry them in the merged batch
// itself with Stage.
func TestStagedObserver(t *testing.T) {
	var seen coreEvents
	g := groupcommit.New[string, arm](memstore.New(), &seen, mutation.Set{})
	write(t, g, 0, []uint64{1}, nil)
	if len(seen) != 1 || seen[0].Txn != 1 {
		t.Fatalf("staged observer saw %v at Update", seen)
	}

	var published coreEvents
	var cause uint64 = 7
	st := &restager{cause: &cause}
	g2 := groupcommit.New[string, arm](core.Publishing(memstore.New(), &published), st, mutation.Set{})
	st.g = g2
	write(t, g2, 0, []uint64{1}, nil)
	if len(published) != 0 {
		t.Fatal("published before the commit")
	}
	if err := g2.Commit(&released{}); err != nil {
		t.Fatal(err)
	}
	if len(published) != 1 || published[0].Cause != 7 {
		t.Fatalf("published %v, want one event with cause 7", published)
	}
}

// TestEffectsBeforeFirstStep checks that effects buffered before any Step
// belong to step 0.
func TestEffectsBeforeFirstStep(t *testing.T) {
	g := groupcommit.New[string, arm](memstore.New(), nil, mutation.Set{})
	g.Send(&core.Message{Kind: core.MsgStatus})
	var r released
	if err := g.Commit(&r); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(r.log, []string{"send 0 Status"}) {
		t.Fatalf("released %v", r.log)
	}
}

// TestSteadyStateDoesNotAllocate checks that a group reused for the same
// working set does not allocate.
func TestSteadyStateDoesNotAllocate(t *testing.T) {
	g := groupcommit.New[string, arm](nopStore{}, nil, mutation.Set{})
	var b core.Batch
	b.Put(key(1), []byte{1, 2, 3})
	ev := core.Event{Kind: core.EvTransition}
	m := core.Message{Kind: core.MsgPay}
	var r nopReleaser
	run := func() {
		for range 4 {
			g.Step()
			b.Emit(&ev)
			_ = g.Update(&b)
			g.Observe("x")
			g.Send(&m)
			g.Arm(arm{})
		}
		_ = g.Commit(&r)
	}
	run()
	if n := testing.AllocsPerRun(100, run); n != 0 {
		t.Fatalf("%v allocations per group", n)
	}
}

type coreEvents []core.Event

func (e *coreEvents) Observe(ev *core.Event) { *e = append(*e, *ev) }

// restager sets the cause of each staged event and carries it in the
// merged batch, as the simulator does.
type restager struct {
	g     *group
	cause *uint64
}

func (s *restager) Observe(e *core.Event) {
	e.Cause = *s.cause
	s.g.Stage(e)
}

type nopStore struct{}

func (nopStore) Update(*core.Batch) error                         { return nil }
func (nopStore) Load(func(k core.Key, v []byte) error) error      { return nil }
func (nopStore) Journal(func(seq uint64, rec []byte) error) error { return nil }
func (nopStore) Prune() error                                     { return nil }

type nopReleaser struct{}

func (nopReleaser) Observe(int, *string)    {}
func (nopReleaser) Send(int, *core.Message) {}
func (nopReleaser) Arm(int, *arm)           {}

// pruneCounting counts Prunes on a memory store, and can fail its Updates.
type pruneCounting struct {
	*memstore.Store
	prunes int
	fail   bool
}

func (p *pruneCounting) Update(b *core.Batch) error {
	if p.fail {
		return errDown
	}
	return p.Store.Update(b)
}

func (p *pruneCounting) Prune() error {
	p.prunes++
	return p.Store.Prune()
}

// TestPruneFollowsTheCommit checks that a step's Prune reaches the real
// store only after the group's write succeeded, and never for a group that
// failed or was abandoned.
func TestPruneFollowsTheCommit(t *testing.T) {
	st := &pruneCounting{Store: memstore.New()}
	g := groupcommit.New[string, arm](st, nil, mutation.Set{})
	write(t, g, 0, []uint64{1}, nil)
	if err := g.Prune(); err != nil || st.prunes != 0 {
		t.Fatalf("Prune = %v, real prunes %d before the commit", err, st.prunes)
	}
	if err := g.Commit(&released{}); err != nil || st.prunes != 1 {
		t.Fatalf("Commit = %v, real prunes %d, want 1", err, st.prunes)
	}
	if err := g.Commit(&released{}); err != nil || st.prunes != 1 {
		t.Fatalf("an empty group pruned again: %v, %d", err, st.prunes)
	}
	write(t, g, 0, []uint64{2}, nil)
	_ = g.Prune()
	g.Abort()
	st.fail = true
	write(t, g, 0, []uint64{3}, nil)
	_ = g.Prune()
	if err := g.Commit(&released{}); !errors.Is(err, errDown) || st.prunes != 1 {
		t.Fatalf("Commit = %v, real prunes %d after an abort and a failed write, want 1", err, st.prunes)
	}
}
