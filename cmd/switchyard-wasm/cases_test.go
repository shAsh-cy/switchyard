//go:build mutation

package main

import (
	"encoding/hex"
	"fmt"
	"strconv"
	"testing"
	"time"

	"github.com/shAsh-cy/switchyard/cmd/internal/world"
	"github.com/shAsh-cy/switchyard/internal/trace"
)

// seedsDir is the determinism corpus, relative to this package.
const seedsDir = "../../testdata/seeds"

// parityMarker starts every result line that TestParityCases prints.
const parityMarker = "PARITY"

// parityCase is one replay compared natively and in WebAssembly.
type parityCase struct {
	seed      uint64
	profile   string
	mutations string
}

func (c parityCase) name() string {
	return fmt.Sprintf("%d/%s/%s", c.seed, orDash(c.profile), orDash(c.mutations))
}

func orDash(s string) string {
	if s == "" {
		return "-"
	}
	return s
}

// fixedCases add mutated runs and the profiles the corpus does not cover.
// M09 is the mutation implemented in internal/sim; seed 2 of the swarm
// profile violates I4 with it. Seed 1 of the retention profile violates I6
// with M18.
var fixedCases = []parityCase{
	{seed: 2, profile: "swarm", mutations: "M09"},
	{seed: 1, profile: "crashy", mutations: "M09"},
	{seed: 42, profile: "lossy", mutations: "M09"},
	{seed: 3, profile: "timeouts"},
	{seed: 5, profile: "partitions", mutations: "M01,M05"},
	{seed: 1, profile: "retention"},
	{seed: 1, profile: "retention", mutations: "M18"},
}

func parityCases(t *testing.T) []parityCase {
	t.Helper()
	entries, err := world.ReadCorpus(seedsDir)
	if err != nil {
		t.Fatal(err)
	}
	cases := make([]parityCase, 0, len(entries)+len(fixedCases))
	for _, e := range entries {
		cases = append(cases, parityCase{seed: e.Seed, profile: e.Profile, mutations: e.Mutation})
	}
	return append(cases, fixedCases...)
}

// huntCase is the hunt slice compared natively and in WebAssembly.
var huntCase = huntArgs{start: "1", step: "1", maxMillis: int(time.Hour / time.Millisecond), profile: "swarm", mutations: "M09"}

// parityLines runs every case through the functions the browser calls and
// returns one line per case: name, state hash, trace SHA-256, and the hunt
// result.
func parityLines(t *testing.T) []string {
	t.Helper()
	var lines []string
	for _, c := range parityCases(t) {
		out, err := replay(strconv.FormatUint(c.seed, 10), c.profile, c.mutations, workload{})
		if err != nil {
			t.Fatalf("%s: %v", c.name(), err)
		}
		sum := trace.Hash(out.Trace)
		lines = append(lines, fmt.Sprintf("%s replay %s %s %s", parityMarker, c.name(),
			world.Hex64(out.Result.StateHash), hex.EncodeToString(sum[:])))
	}
	huntCase.now = time.Now
	r, err := hunt(huntCase)
	if err != nil {
		t.Fatalf("hunt: %v", err)
	}
	lines = append(lines, fmt.Sprintf("%s hunt %s found=%t seed=%d tried=%d invariant=%d txn=%d", parityMarker,
		huntCase.mutations, r.Found, r.Seed, r.SeedsTried, r.Violation.Invariant, r.Violation.Txn))
	return lines
}

// TestParityCases prints the parity lines. TestWasmParity runs it under
// GOOS=js GOARCH=wasm and compares its output with a native run.
func TestParityCases(t *testing.T) {
	for _, l := range parityLines(t) {
		fmt.Println(l)
	}
}
