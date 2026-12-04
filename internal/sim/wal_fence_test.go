package sim

import (
	"errors"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/mutation"
)

// TestWALLateWriteFencedByRecover checks the fence of ADR 0015: a write that
// reported a crash and is still on its way never lands once the store has
// recovered, but lands if it arrives before the recovery.
func TestWALLateWriteFencedByRecover(t *testing.T) {
	s, err := writeTwo(t, walFault{mode: crashLate}, mutation.Set{})
	if !errors.Is(err, core.ErrCrashed) {
		t.Fatalf("Update err = %v, want ErrCrashed", err)
	}
	if got := snap(t, s); len(got.keys) != 1 {
		t.Fatalf("keys before landing = %v, want only key 1", got.keys)
	}
	if landed, err := s.land(); landed || err != nil {
		t.Fatalf("land after recover = %v, %v; want fenced", landed, err)
	}
	if got := snap(t, s); len(got.keys) != 1 || len(got.journal) != 0 {
		t.Fatalf("after fenced landing keys = %v, journal = %v", got.keys, got.journal)
	}

	early := newWALStore(&scriptedFaults{next: []walFault{{mode: crashLate}}}, mutation.Set{}, nil)
	var b core.Batch
	b.Put(key(2), []byte("two"))
	if err := early.Update(&b); !errors.Is(err, core.ErrCrashed) {
		t.Fatalf("Update err = %v", err)
	}
	if landed, err := early.land(); !landed || err != nil {
		t.Fatalf("land before recover = %v, %v; want landed", landed, err)
	}
	if err := early.recover(); err != nil {
		t.Fatal(err)
	}
	if got := snap(t, early); got.keys[key(2)] != "two" {
		t.Fatalf("keys = %v, want the landed write", got.keys)
	}
}
