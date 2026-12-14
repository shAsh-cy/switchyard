package core_test

import (
	"errors"
	"slices"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/coretest"
	"github.com/shAsh-cy/switchyard/internal/core/mutation"
)

const window = 10 * core.Second

func at(c *coretest.Clock, s int64) { c.T = core.Time(s * int64(core.Second)) }

// armedPrunes returns the delays of the prune timers armed since the last
// call.
func armedPrunes(t *testing.T, c *coretest.Clock) []core.Duration {
	t.Helper()
	var out []core.Duration
	for _, a := range c.Take() {
		if a.Timer.Kind != core.TimerPrune || a.Timer.Txn != 0 {
			t.Fatalf("unexpected timer %+v", a.Timer)
		}
		out = append(out, a.D)
	}
	return out
}

func TestRetentionOffDoesNothing(t *testing.T) {
	r := core.NewRetention[core.TxnID](0, mutation.Set{})
	c := &coretest.Clock{}
	r.Settle(1, c)
	r.Touch(1, c)
	if r.Enabled() || len(c.Take()) != 0 || len(r.Expired(c, nil)) != 0 {
		t.Fatal("a zero window armed a timer or expired a key")
	}
}

// TestRetentionPrunesIdleKeys walks one timer through settles, touches,
// and sweeps: a key is due only once the window has passed since the last
// message about it, and the timer is armed once while keys remain.
func TestRetentionPrunesIdleKeys(t *testing.T) {
	r := core.NewRetention[core.TxnID](window, mutation.Set{})
	c := &coretest.Clock{}
	r.Settle(1, c)
	at(c, 2)
	r.Settle(2, c)
	r.Touch(3, c) // not settled: ignored
	if got := armedPrunes(t, c); !slices.Equal(got, []core.Duration{window}) {
		t.Fatalf("armed %v, want one timer for the window", got)
	}
	at(c, 6)
	r.Touch(1, c)
	at(c, 10)
	if got := r.Expired(c, nil); len(got) != 0 {
		t.Fatalf("expired %v at 10 s, want none: 1 was touched at 6 s", got)
	}
	// The front is 2, due at 12 s, but a sweep runs at most every window/4.
	if got := armedPrunes(t, c); !slices.Equal(got, []core.Duration{window / 4}) {
		t.Fatalf("armed %v at 10 s, want window/4", got)
	}
	at(c, 12)
	if got := r.Expired(c, nil); !slices.Equal(got, []core.TxnID{2}) {
		t.Fatalf("expired %v at 12 s, want [2]", got)
	}
	// 1 is due at 16 s.
	if got := armedPrunes(t, c); !slices.Equal(got, []core.Duration{4 * core.Second}) {
		t.Fatalf("armed %v at 12 s, want 4 s", got)
	}
	at(c, 16)
	if got := r.Expired(c, nil); !slices.Equal(got, []core.TxnID{1}) {
		t.Fatalf("expired %v at 16 s, want [1]", got)
	}
	if got := armedPrunes(t, c); len(got) != 0 {
		t.Fatalf("armed %v with nothing left", got)
	}
	r.Touch(1, c)
	r.Settle(1, c)
	if got := armedPrunes(t, c); !slices.Equal(got, []core.Duration{window}) {
		t.Fatalf("a key settled again after its prune armed %v", got)
	}
}

// TestRetentionSweepsManyKeys settles keys over time and checks that every
// key is pruned once, never before its window, and in the order settled.
func TestRetentionSweepsManyKeys(t *testing.T) {
	r := core.NewRetention[core.TxnID](window, mutation.Set{})
	c := &coretest.Clock{}
	settledAt := map[core.TxnID]core.Time{}
	var pruned []core.TxnID
	for s := int64(0); s < 200; s++ {
		at(c, s)
		if s < 100 {
			id := core.TxnID(s + 1)
			r.Settle(id, c)
			settledAt[id] = c.T
		}
		c.Take() // the loop sweeps every second, whatever the timer asks for
		for _, id := range r.Expired(c, nil) {
			if c.T.Sub(settledAt[id]) < window {
				t.Fatalf("key %d pruned %v after it settled", id, c.T.Sub(settledAt[id]))
			}
			pruned = append(pruned, id)
		}
	}
	if len(pruned) != 100 || !slices.IsSorted(pruned) {
		t.Fatalf("pruned %d keys, sorted %v", len(pruned), slices.IsSorted(pruned))
	}
}

// TestSweepCommitsThenForgets checks that Sweep stages every expired key
// into one batch, forgets the keys only after the commit, and leaves them in
// memory when the commit fails.
func TestSweepCommitsThenForgets(t *testing.T) {
	rig := coretest.NewRig(core.NodeSwitch, 2)
	r := core.NewRetention[core.TxnID](window, mutation.Set{})
	r.Settle(1, rig.Clock)
	r.Settle(2, rig.Clock)
	at(rig.Clock, 10)
	var b core.Batch
	var staged, forgot []core.TxnID
	stage := func(id core.TxnID, b *core.Batch) {
		staged = append(staged, id)
		b.Delete(core.Key{Space: core.SpaceTxn, ID: uint64(id)})
	}
	forget := func(id core.TxnID) { forgot = append(forgot, id) }
	rig.Store.CrashNext(coretest.CrashBeforeApply)
	if _, err := r.Sweep(&rig.Env, &b, nil, stage, forget); !errors.Is(err, core.ErrCrashed) || len(forgot) != 0 {
		t.Fatalf("Sweep = %v, forgot %v after a failed commit", err, forgot)
	}
	r2 := core.NewRetention[core.TxnID](window, mutation.Set{})
	r2.Settle(3, rig.Clock)
	at(rig.Clock, 20)
	staged = nil
	got, err := r2.Sweep(&rig.Env, &b, nil, stage, forget)
	if err != nil || !slices.Equal(got, []core.TxnID{3}) || !slices.Equal(staged, got) || !slices.Equal(forgot, got) {
		t.Fatalf("Sweep = %v, %v; staged %v, forgot %v", got, err, staged, forgot)
	}
	if got, err := r2.Sweep(&rig.Env, &b, got, stage, forget); err != nil || len(got) != 0 {
		t.Fatalf("an empty Sweep = %v, %v", got, err)
	}
}
