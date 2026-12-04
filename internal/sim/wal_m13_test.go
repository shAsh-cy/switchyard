//go:build mutation

package sim

import (
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core/mutation"
)

// TestWALM13LandsAfterRecover shows the injected bug: a write made before
// the recovery lands after it, behind the back of the rebuilt actor.
func TestWALM13LandsAfterRecover(t *testing.T) {
	m13, err := mutation.New(mutation.M13)
	if err != nil {
		t.Fatal(err)
	}
	s, _ := writeTwo(t, walFault{mode: crashLate}, m13)
	if landed, err := s.land(); !landed || err != nil {
		t.Fatalf("land = %v, %v; want landed", landed, err)
	}
	if got := snap(t, s); len(got.keys) != 3 || len(got.journal) != 1 {
		t.Fatalf("keys = %v, journal = %v; want the late batch applied", got.keys, got.journal)
	}
}
