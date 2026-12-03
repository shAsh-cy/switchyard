package world_test

import (
	"errors"
	"testing"

	"github.com/shAsh-cy/switchyard/cmd/internal/world"
)

func TestHuntStridesAndStops(t *testing.T) {
	r, err := world.Hunt(world.HuntSlice{Base: world.Options{Profile: "calm"}, Start: 5, Step: 3, MaxSeeds: 2})
	if err != nil {
		t.Fatal(err)
	}
	if r.Found || r.SeedsTried != 2 || r.NextSeed != 11 || r.Events == 0 {
		t.Fatalf("result = %+v, want 2 seeds, next seed 11, no violation", r)
	}

	calls := 0
	r, err = world.Hunt(world.HuntSlice{Base: world.Options{Profile: "calm"}, Start: 1, Step: 1, More: func() bool {
		calls++
		return false
	}})
	if err != nil {
		t.Fatal(err)
	}
	if r.SeedsTried != 1 || r.NextSeed != 2 || calls != 1 {
		t.Fatalf("result = %+v after %d calls, want one seed", r, calls)
	}
}

func TestHuntRejectsZeroStep(t *testing.T) {
	if _, err := world.Hunt(world.HuntSlice{Start: 1}); !errors.Is(err, world.ErrOptions) {
		t.Fatalf("err = %v", err)
	}
}
