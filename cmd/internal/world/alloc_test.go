package world_test

import (
	"testing"

	"github.com/shAsh-cy/switchyard/cmd/internal/world"
	"github.com/shAsh-cy/switchyard/internal/core"
)

// allocsPerEvent returns the heap allocations per event of the real actors,
// the simulator, and the invariant monitor in check mode, on one seed of
// profile. It compares a run with a 20 s and a 60 s fault phase, so that
// setup cost cancels out and what remains is the cost of the extra events.
func allocsPerEvent(t *testing.T, profile string) float64 {
	t.Helper()
	run := func(phase core.Duration) (allocs float64, events uint64) {
		allocs = testing.AllocsPerRun(1, func() {
			out, err := world.Run(world.Options{Seed: 1, Profile: profile, FaultPhase: phase})
			if err != nil {
				t.Fatal(err)
			}
			if v := out.Result.Violation; v != nil {
				t.Fatalf("%s: %s", v.Invariant, v.Detail)
			}
			events = out.Result.Events
		})
		return allocs, events
	}
	const short, long = 20 * core.Second, 60 * core.Second
	a, ea := run(short)
	b, eb := run(long)
	per := (b - a) / float64(eb-ea)
	t.Logf("%s: %.0f allocations for %d events, %.0f for %d events, %.4f per event", profile, a, ea, b, eb, per)
	return per
}

// TestRealActorAllocationBudget pins the allocations per event of a world
// with the real protocol actors. Measured on seed 1: 0.012 per event on
// the calm profile, which is the amortised growth of maps and slices that
// hold one entry per payment, and 0.224 on the retention profile, almost
// all of it actors rebuilding their maps in Recover after a crash. A
// payment takes about 35 to 40 events, so one more allocation per payment
// adds about 0.025 per event and exceeds either budget.
func TestRealActorAllocationBudget(t *testing.T) {
	if testing.Short() {
		t.Skip("long")
	}
	for _, tc := range []struct {
		profile string
		budget  float64
	}{
		{"calm", 0.02},
		{"retention", 0.24},
	} {
		t.Run(tc.profile, func(t *testing.T) {
			if per := allocsPerEvent(t, tc.profile); per > tc.budget {
				t.Fatalf("%.4f allocations per event exceeds the budget of %g", per, tc.budget)
			}
		})
	}
}
