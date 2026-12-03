package main

import (
	"bytes"
	"errors"
	"testing"
	"time"

	"github.com/shAsh-cy/switchyard/cmd/internal/world"
	"github.com/shAsh-cy/switchyard/internal/core/mutation"
	"github.com/shAsh-cy/switchyard/internal/sim"
	"github.com/shAsh-cy/switchyard/internal/trace"
)

// TestReplayMatchesWorld checks that the browser entry point records the
// same trace as the CLI's composition.
func TestReplayMatchesWorld(t *testing.T) {
	got, err := replay("7", "calm", "")
	if err != nil {
		t.Fatal(err)
	}
	want, err := world.Run(world.Options{Seed: 7, Profile: "calm", Mode: sim.ModeRecord})
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got.Trace, want.Trace) || got.Result.StateHash != want.Result.StateHash {
		t.Fatal("replay differs from world.Run")
	}
}

func TestReplayRejectsBadArguments(t *testing.T) {
	cases := []struct{ seed, profile, mutations string }{
		{"-1", "calm", ""},
		{"18446744073709551616", "calm", ""},
		{"x", "calm", ""},
		{"1", "nope", ""},
		{"1", "calm", "M11"},
	}
	for _, c := range cases {
		if _, err := replay(c.seed, c.profile, c.mutations); err == nil {
			t.Errorf("replay(%q, %q, %q) succeeded", c.seed, c.profile, c.mutations)
		}
	}
}

// TestHuntSlice checks that a slice stops when its time is up, after at
// least one seed, and continues where it stopped.
func TestHuntSlice(t *testing.T) {
	clock := time.Unix(0, 0)
	now := func() time.Time {
		clock = clock.Add(time.Millisecond)
		return clock
	}
	r, err := hunt(huntArgs{start: "10", step: "4", maxMillis: 3, profile: "calm", now: now})
	if err != nil {
		t.Fatal(err)
	}
	// Each clock read advances 1 ms. The deadline is 1+3 ms; the reads after
	// seeds 10, 14, and 18 return 2, 3, and 4 ms, so the third ends the slice.
	if r.SeedsTried != 3 || r.NextSeed != 22 || r.Found {
		t.Fatalf("result = %+v", r)
	}
	if _, err := hunt(huntArgs{start: "1", step: "0", maxMillis: 1, profile: "calm", now: now}); !errors.Is(err, world.ErrOptions) {
		t.Fatalf("step 0: err = %v", err)
	}
	if _, err := hunt(huntArgs{start: "x", step: "1", maxMillis: 1, profile: "calm", now: now}); err == nil {
		t.Fatal("bad start seed accepted")
	}
}

func TestVersion(t *testing.T) {
	v := version()
	if v.traceVersion != trace.Version || v.mutations != mutation.Enabled || v.goVersion == "" {
		t.Fatalf("version = %+v", v)
	}
}

func TestHex64(t *testing.T) {
	for in, want := range map[uint64]string{0: "0x0000000000000000", 0xabc: "0x0000000000000abc", 1<<64 - 1: "0xffffffffffffffff"} {
		if got := hex64(in); got != want {
			t.Errorf("hex64(%#x) = %q, want %q", in, got, want)
		}
	}
}
