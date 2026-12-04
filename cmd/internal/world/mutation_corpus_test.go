package world_test

import (
	"encoding/json"
	"os"
	"strconv"
	"testing"

	"github.com/shAsh-cy/switchyard/cmd/internal/world"
	"github.com/shAsh-cy/switchyard/internal/core/mutation"
)

// mutationTable is the generated table read by the web UI.
const mutationTable = "../../../web/src/gen/mutations.json"

func mutationEntries(t *testing.T) []world.CorpusEntry {
	t.Helper()
	var out []world.CorpusEntry
	for _, e := range readCorpus(t, seedsDir) {
		if e.Mutation != "" {
			out = append(out, e)
		}
	}
	return out
}

// TestMutationCorpus replays every mutation seed with its mutation and
// requires the expected invariant to fire. Every mutation has a seed, except
// those documented as undetected (world.Undetected).
func TestMutationCorpus(t *testing.T) {
	if !mutation.Enabled {
		t.Skip("needs -tags mutation")
	}
	covered := map[string]bool{}
	for _, e := range mutationEntries(t) {
		covered[e.Mutation] = true
		t.Run(e.Where+"/"+e.Mutation, func(t *testing.T) {
			out, err := world.Run(options(t, e))
			v := out.Result.Violation
			if v == nil {
				t.Fatalf("seed %d with %s: no violation (err %v), want %s", e.Seed, e.Mutation, err, e.Expect)
			}
			if got := "I" + strconv.Itoa(int(v.Invariant)); got != e.Expect {
				t.Fatalf("seed %d with %s: %s fired, want %s: %s", e.Seed, e.Mutation, got, e.Expect, v.Detail)
			}
		})
	}
	for _, id := range mutation.All() {
		if !covered[id.Name()] && !world.Undetected(id) {
			t.Errorf("no corpus seed for %s", id.Name())
		}
	}
}

// TestMutationCorpusHasTableExamples requires every example seed of the
// generated mutation table to be in the corpus with its mutation.
func TestMutationCorpusHasTableExamples(t *testing.T) {
	b, err := os.ReadFile(mutationTable)
	if err != nil {
		t.Fatal(err)
	}
	var table struct {
		Measured  bool `json:"measured"`
		Mutations []struct {
			ID          string         `json:"id"`
			Fired       map[string]int `json:"fired"`
			ExampleSeed *uint64        `json:"example_seed"`
		} `json:"mutations"`
	}
	if err := json.Unmarshal(b, &table); err != nil {
		t.Fatal(err)
	}
	if !table.Measured {
		t.Skip("the table has not been measured")
	}
	if len(table.Mutations) != mutation.Count {
		// The examples were measured for another mutation set, so they
		// cannot be checked until make mutation-table runs again.
		t.Skipf("the table lists %d mutations but there are %d: run make mutation-table",
			len(table.Mutations), mutation.Count)
	}
	entries := mutationEntries(t)
	for _, row := range table.Mutations {
		if row.ExampleSeed == nil {
			continue
		}
		found := false
		for _, e := range entries {
			if e.Seed == *row.ExampleSeed && e.Mutation == row.ID && row.Fired[e.Expect] > 0 {
				found = true
			}
		}
		if !found {
			t.Errorf("%s: example seed %d is not in the corpus with an invariant the table saw fire", row.ID, *row.ExampleSeed)
		}
	}
}
