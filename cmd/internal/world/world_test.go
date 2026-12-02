package world_test

import (
	"bufio"
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/shAsh-cy/switchyard/cmd/internal/world"
	"github.com/shAsh-cy/switchyard/internal/core/mutation"
	"github.com/shAsh-cy/switchyard/internal/sim"
	"github.com/shAsh-cy/switchyard/internal/trace"
)

const seedsDir = "../../../testdata/seeds"

// corpusEntry is one line of a seed corpus file.
type corpusEntry struct {
	seed    uint64
	profile string
	where   string
}

// readCorpus parses every *.txt file in dir (format: testdata/seeds/README.md).
func readCorpus(t *testing.T, dir string) []corpusEntry {
	t.Helper()
	files, err := filepath.Glob(filepath.Join(dir, "*.txt"))
	if err != nil || len(files) == 0 {
		t.Fatalf("no corpus files in %s (%v)", dir, err)
	}
	var out []corpusEntry
	for _, name := range files {
		out = append(out, parseCorpus(t, name)...)
	}
	return out
}

func parseCorpus(t *testing.T, name string) []corpusEntry {
	t.Helper()
	body, err := os.ReadFile(name)
	if err != nil {
		t.Fatal(err)
	}
	var out []corpusEntry
	sc := bufio.NewScanner(bytes.NewReader(body))
	for line := 1; sc.Scan(); line++ {
		text, _, _ := strings.Cut(sc.Text(), "#")
		fields := strings.Fields(text)
		if len(fields) == 0 {
			continue
		}
		if len(fields) > 2 {
			t.Fatalf("%s:%d: want <seed> [profile], got %q", name, line, sc.Text())
		}
		seed, err := strconv.ParseUint(fields[0], 10, 64)
		if err != nil {
			t.Fatalf("%s:%d: %v", name, line, err)
		}
		e := corpusEntry{seed: seed, where: filepath.Base(name) + ":" + strconv.Itoa(line)}
		if len(fields) == 2 {
			e.profile = fields[1]
		}
		out = append(out, e)
	}
	if err := sc.Err(); err != nil {
		t.Fatal(err)
	}
	return out
}

// fixedSeeds are run in addition to the corpus.
var fixedSeeds = []uint64{0, 2, 3, 42, 0xdeadbeef}

// TestDeterminismCorpus runs every corpus seed and a few fixed seeds twice in
// record mode and requires byte-identical traces and identical state hashes.
func TestDeterminismCorpus(t *testing.T) {
	entries := readCorpus(t, seedsDir)
	for _, s := range fixedSeeds {
		entries = append(entries, corpusEntry{seed: s, where: "fixed"})
	}
	for _, e := range entries {
		t.Run(e.where+"/"+strconv.FormatUint(e.seed, 10), func(t *testing.T) {
			opts := world.Options{Seed: e.seed, Profile: e.profile, Mode: sim.ModeRecord}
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
	body := "# comment\n\n5\n6 calm # six\n  18446744073709551615 crashy\n"
	if err := os.WriteFile(filepath.Join(dir, "a.txt"), []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	got := readCorpus(t, dir)
	want := []corpusEntry{{5, "", "a.txt:3"}, {6, "calm", "a.txt:4"}, {1<<64 - 1, "crashy", "a.txt:5"}}
	if len(got) != len(want) {
		t.Fatalf("entries = %+v", got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("entry %d = %+v, want %+v", i, got[i], want[i])
		}
	}
}

func TestParseMutations(t *testing.T) {
	s, err := world.ParseMutations(" ")
	if err != nil || s.Bits() != 0 {
		t.Fatalf("empty list: %v %v", s, err)
	}
	if _, err := world.ParseMutations("M11"); !errors.Is(err, mutation.ErrUnknown) {
		t.Fatalf("M11: err = %v", err)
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
