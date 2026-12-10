package runtime_test

import (
	"testing"
	"time"

	"github.com/shAsh-cy/switchyard/internal/runtime"
)

// TestSteadyTimeIgnoresWallClockJumps replays a credit_result_lost payment
// once seen in the sandbox: the reserve 0.3 ms after creation, then the credit
// deadline 2 s later, while the system's wall clock stepped forward by
// 3 h 57 min in between (a virtual machine resynchronising its clock). The
// transitions read their monotonic distances, not the step.
func TestSteadyTimeIgnoresWallClockJumps(t *testing.T) {
	base := time.Date(2026, 12, 8, 6, 35, 0, 0, time.UTC)
	elapsed := []time.Duration{0, 300 * time.Microsecond, 2*time.Second + 1500*time.Microsecond}
	i := 0
	clock := runtime.NewSteadyTimeFrom(base, func(time.Time) time.Duration { return elapsed[i] })
	for i = range elapsed {
		if got := clock.Now().Sub(base); got != elapsed[i] {
			t.Fatalf("reading %d: %v after the start, want %v", i, got, elapsed[i])
		}
	}
}

// TestSteadyTimeStartsAtTheWallClock checks the production clock reads the
// wall-clock time it started at and never goes back.
func TestSteadyTimeStartsAtTheWallClock(t *testing.T) {
	before := time.Now()
	clock := runtime.NewSteadyTime()
	first := clock.Now()
	if d := first.Sub(before); d < 0 || d > time.Minute {
		t.Fatalf("first reading %v from the wall clock", d)
	}
	for range 1000 {
		next := clock.Now()
		if next.Before(first) {
			t.Fatalf("went back from %v to %v", first, next)
		}
		first = next
	}
}
