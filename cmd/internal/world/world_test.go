package world_test

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"testing"

	"github.com/shAsh-cy/switchyard/cmd/internal/world"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/mutation"
	"github.com/shAsh-cy/switchyard/internal/sim"
	"github.com/shAsh-cy/switchyard/internal/trace"
)

const seedsDir = "../../../testdata/seeds"

// options returns the run options of e. A mutation entry needs a binary
// built with the mutation tag.
func options(t *testing.T, e world.CorpusEntry) world.Options {
	t.Helper()
	o, err := e.Options()
	if err != nil {
		t.Fatal(err)
	}
	return o
}

func readCorpus(t *testing.T, dir string) []world.CorpusEntry {
	t.Helper()
	entries, err := world.ReadCorpus(dir)
	if err != nil {
		t.Fatal(err)
	}
	return entries
}

// fixedSeeds are run in addition to the corpus.
var fixedSeeds = []uint64{0, 2, 3, 42, 0xdeadbeef}

// TestDeterminismCorpus runs every corpus seed and a few fixed seeds twice in
// record mode and requires byte-identical traces and identical state hashes.
func TestDeterminismCorpus(t *testing.T) {
	entries := readCorpus(t, seedsDir)
	for _, s := range fixedSeeds {
		entries = append(entries, world.CorpusEntry{Seed: s, Where: "fixed"})
	}
	for _, e := range entries {
		t.Run(e.Where+"/"+strconv.FormatUint(e.Seed, 10), func(t *testing.T) {
			if e.Mutation != "" && !mutation.Enabled {
				t.Skip("mutation seed; needs -tags mutation")
			}
			opts := options(t, e)
			opts.Mode = sim.ModeRecord
			first, err := world.Run(opts)
			if err != nil {
				t.Fatalf("first run: %v", err)
			}
			second, err := world.Run(opts)
			if err != nil {
				t.Fatalf("second run: %v", err)
			}
			if len(first.Trace) == 0 {
				t.Fatal("record mode produced no trace")
			}
			if !bytes.Equal(first.Trace, second.Trace) {
				h1, h2 := trace.Hash(first.Trace), trace.Hash(second.Trace)
				t.Fatalf("trace differs between runs: %x (%d bytes) vs %x (%d bytes)",
					h1, len(first.Trace), h2, len(second.Trace))
			}
			if first.Result.StateHash != second.Result.StateHash {
				t.Fatalf("state hash differs: %#x vs %#x", first.Result.StateHash, second.Result.StateHash)
			}
		})
	}
}

func TestReadCorpusFormat(t *testing.T) {
	dir := t.TempDir()
	body := "# comment\n\n5\n6 calm # six\n  18446744073709551615 crashy\n7 M04:I3\n8 lossy M10:I8 # m\n" +
		"9 timeouts payments=2 accounts=1 banks=3 fault-phase=1500ms story=lost-credit txn=2\n" +
		"10 calm group=on\n11 group=off\n"
	if err := os.WriteFile(filepath.Join(dir, "a.txt"), []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	got := readCorpus(t, dir)
	want := []world.CorpusEntry{
		{Seed: 5, Where: "a.txt:3"}, {Seed: 6, Profile: "calm", Where: "a.txt:4"},
		{Seed: 1<<64 - 1, Profile: "crashy", Where: "a.txt:5"},
		{Seed: 7, Where: "a.txt:6", Mutation: "M04", Expect: "I3"},
		{Seed: 8, Profile: "lossy", Where: "a.txt:7", Mutation: "M10", Expect: "I8"},
		{Seed: 9, Profile: "timeouts", Where: "a.txt:8", Size: world.Size{Payments: 2, AccountsPerBank: 1, Banks: 3},
			FaultPhase: 1500 * core.Millisecond, Story: "lost-credit", Txn: 2},
		{Seed: 10, Profile: "calm", Where: "a.txt:9", Group: sim.GroupOn},
		{Seed: 11, Where: "a.txt:10", Group: sim.GroupOff},
	}
	if len(got) != len(want) {
		t.Fatalf("entries = %+v", got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("entry %d = %+v, want %+v", i, got[i], want[i])
		}
	}
}

func TestReadCorpusErrors(t *testing.T) {
	cases := map[string]string{
		"too many fields":   "5 calm M04:I3 extra\n",
		"bad seed":          "five\n",
		"negative seed":     "-1\n",
		"unknown mutation":  "5 M99:I3\n",
		"unknown invariant": "5 M04:I12\n",
		"profile last":      "5 M04:I3 calm\n",
		"setting first":     "5 payments=1 calm\n",
		"unknown setting":   "5 colour=red\n",
		"zero payments":     "5 payments=0\n",
		"repeated setting":  "5 banks=2 banks=3\n",
		"bad duration":      "5 fault-phase=soon\n",
		"unknown group":     "5 group=maybe\n",
		"default group":     "5 group=profile\n",
		"repeated group":    "5 group=on group=off\n",
	}
	for name, body := range cases {
		dir := t.TempDir()
		if err := os.WriteFile(filepath.Join(dir, "a.txt"), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := world.ReadCorpus(dir); !errors.Is(err, world.ErrCorpus) {
			t.Errorf("%s: err = %v", name, err)
		}
	}
	if _, err := world.ReadCorpus(t.TempDir()); !errors.Is(err, world.ErrCorpus) {
		t.Errorf("empty directory: err = %v", err)
	}
}

func TestParseMutations(t *testing.T) {
	s, err := world.ParseMutations(" ")
	if err != nil || s.Bits() != 0 {
		t.Fatalf("empty list: %v %v", s, err)
	}
	if _, err := world.ParseMutations("M99"); !errors.Is(err, mutation.ErrUnknown) {
		t.Fatalf("M99: err = %v", err)
	}
	s, err = world.ParseMutations("M01, m04")
	if !mutation.Enabled {
		if !errors.Is(err, mutation.ErrDisabled) {
			t.Fatalf("mutations in a normal build: err = %v", err)
		}
		return
	}
	if err != nil {
		t.Fatal(err)
	}
	if s.Bits() != 1<<1|1<<4 || world.MutationNames(s) != "M01,M04" {
		t.Fatalf("bits %b names %q", s.Bits(), world.MutationNames(s))
	}
}

func TestOptionsHeader(t *testing.T) {
	h := world.Options{Seed: 9, Banks: 3}.Header(77)
	want := trace.Header{Seed: 9, ProfileDigest: 77, Nodes: 6, Banks: 3}
	if h != want {
		t.Fatalf("header = %+v, want %+v", h, want)
	}
	if h := (world.Options{}).Header(0); h.Banks != world.DefaultBanks || h.Nodes != 5 {
		t.Fatalf("default header = %+v", h)
	}
}

func TestRunRejectsInvalidOptions(t *testing.T) {
	for _, o := range []world.Options{{Banks: 14}, {Banks: -1}, {Mode: 9}} {
		if _, err := world.Run(o); !errors.Is(err, world.ErrOptions) {
			t.Errorf("%+v: err = %v", o, err)
		}
	}
}

// TestRunsDrainBeforeAudit requires every run that reaches the audit phase to
// have delivered every message to a protocol node first: a duplicate or
// delayed message still queued at the audit could post after it.
func TestRunsDrainBeforeAudit(t *testing.T) {
	const seeds = 40
	for seed := uint64(1); seed <= seeds; seed++ {
		out, err := world.Run(world.Options{Seed: seed})
		if err != nil {
			t.Fatalf("seed %d: %v", seed, err)
		}
		if v := out.Result.Violation; v != nil {
			t.Fatalf("seed %d: %s: %s", seed, v.Invariant, v.Detail)
		}
		if n := out.Result.InFlight; n != 0 {
			t.Fatalf("seed %d: audited with %d messages to protocol nodes still queued", seed, n)
		}
	}
}

func TestHex64(t *testing.T) {
	for in, want := range map[uint64]string{0: "0x0000000000000000", 0xabc: "0x0000000000000abc", 1<<64 - 1: "0xffffffffffffffff"} {
		if got := world.Hex64(in); got != want {
			t.Errorf("Hex64(%#x) = %q, want %q", in, got, want)
		}
	}
}
