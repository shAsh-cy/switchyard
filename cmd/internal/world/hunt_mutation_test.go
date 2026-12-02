//go:build mutation

package world_test

import (
	"testing"

	"github.com/shAsh-cy/switchyard/cmd/internal/world"
)

// TestHuntMatchesRun checks that a hunt reports the same violation as a
// single run of the seed it names.
func TestHuntMatchesRun(t *testing.T) {
	set, err := world.ParseMutations(huntMutation)
	if err != nil {
		t.Fatal(err)
	}
	base := world.Options{Profile: "swarm", Mutations: set}
	r, err := world.Hunt(world.HuntSlice{Base: base, Start: 1, Step: 1, MaxSeeds: 200})
	if err != nil {
		t.Fatal(err)
	}
	if !r.Found {
		t.Fatalf("no violation of %s in %d seeds", huntMutation, r.SeedsTried)
	}
	if r.NextSeed != r.Seed+1 || r.SeedsTried != r.Seed {
		t.Fatalf("result = %+v, want the hunt to stop at its violating seed", r)
	}
	opts := base
	opts.Seed = r.Seed
	out, err := world.Run(opts)
	if err != nil {
		t.Fatal(err)
	}
	if v := out.Result.Violation; v == nil || *v != r.Violation {
		t.Fatalf("run of seed %d: violation %+v, hunt reported %+v", r.Seed, v, r.Violation)
	}
}

// huntMutation is implemented in internal/sim (torn WAL records), so a hunt
// for it finds a violation within a few seeds.
const huntMutation = "M09"
