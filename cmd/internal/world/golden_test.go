package world_test

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/shAsh-cy/switchyard/cmd/internal/world"
	"github.com/shAsh-cy/switchyard/internal/core/mutation"
	"github.com/shAsh-cy/switchyard/internal/sim"
)

// update rewrites testdata/seeds/golden.txt from the current code:
//
//	go test -tags mutation ./cmd/internal/world -run TestGolden -update
var update = flag.Bool("update", false, "rewrite "+world.GoldenFile)

// golden is one line of the golden file.
type golden struct {
	seed      uint64
	profile   string
	mutation  string // "-" for none
	events    uint64
	traceSHA  string
	stateHash string
}

func (g golden) String() string {
	return fmt.Sprintf("%d %s %s %d %s %s", g.seed, g.profile, g.mutation, g.events, g.traceSHA, g.stateHash)
}

func readGolden(t *testing.T, path string) (header []string, lines []golden) {
	t.Helper()
	b, err := os.ReadFile(filepath.Clean(path))
	if err != nil {
		t.Fatal(err)
	}
	sc := bufio.NewScanner(bytes.NewReader(b))
	for sc.Scan() {
		line := sc.Text()
		if strings.HasPrefix(line, "#") || strings.TrimSpace(line) == "" {
			if lines == nil {
				header = append(header, line)
			}
			continue
		}
		f := strings.Fields(line)
		if len(f) != 6 {
			t.Fatalf("%s: malformed line %q", path, line)
		}
		seed, err1 := strconv.ParseUint(f[0], 10, 64)
		events, err2 := strconv.ParseUint(f[3], 10, 64)
		if err1 != nil || err2 != nil {
			t.Fatalf("%s: malformed line %q", path, line)
		}
		lines = append(lines, golden{seed, f[1], f[2], events, f[4], f[5]})
	}
	if len(lines) == 0 {
		t.Fatalf("%s has no runs", path)
	}
	return header, lines
}

// measure runs g's seed, profile, and mutation and returns its results.
func measure(t *testing.T, g golden) golden {
	t.Helper()
	opts := world.Options{Seed: g.seed, Profile: g.profile, Mode: sim.ModeRecord}
	if g.mutation != "-" {
		set, err := world.ParseMutations(g.mutation)
		if err != nil {
			t.Fatal(err)
		}
		opts.Mutations = set
	}
	out, err := world.Run(opts)
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(out.Trace)
	g.events = out.Result.Events
	g.traceSHA = hex.EncodeToString(sum[:])
	g.stateHash = fmt.Sprintf("%016x", out.Result.StateHash)
	return g
}

// TestGolden pins the event count, trace SHA-256, and state hash of a few
// runs, so that any change to what a seed does shows up in review. When a
// change is intended, regenerate the file with -update (see above) and say
// why in the commit.
func TestGolden(t *testing.T) {
	path := filepath.Join(seedsDir, world.GoldenFile)
	header, lines := readGolden(t, path)
	if *update {
		if !mutation.Enabled {
			t.Fatal("-update needs -tags mutation, to measure every line")
		}
		var b strings.Builder
		for _, h := range header {
			b.WriteString(h + "\n")
		}
		for _, g := range lines {
			b.WriteString(measure(t, g).String() + "\n")
		}
		if err := os.WriteFile(path, []byte(b.String()), 0o600); err != nil {
			t.Fatal(err)
		}
		return
	}
	for _, g := range lines {
		t.Run(fmt.Sprintf("%d/%s/%s", g.seed, g.profile, g.mutation), func(t *testing.T) {
			if g.mutation != "-" && !mutation.Enabled {
				t.Skip("mutation run; needs -tags mutation")
			}
			if got := measure(t, g); got != g {
				t.Fatalf("got  %s\nwant %s\n(regenerate with -update if the change is intended)", got, g)
			}
		})
	}
}
