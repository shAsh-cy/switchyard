package world

import (
	"bufio"
	"bytes"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/mutation"
)

// ErrCorpus reports a malformed seed corpus file.
var ErrCorpus = errors.New("world: invalid seed corpus")

// CorpusEntry is one line of a seed corpus file (testdata/seeds/README.md).
type CorpusEntry struct {
	// Seed is the simulator seed.
	Seed uint64
	// Profile is the fault profile, empty for the default.
	Profile string
	// Mutation and Expect are set for a mutation seed: the run enables
	// Mutation (for example "M04") and must report the invariant Expect (for
	// example "I3").
	Mutation string
	Expect   string
	// Where names the file and line, for test names and messages.
	Where string
}

// Options returns the run options of e. A mutation entry needs a binary
// built with the mutation tag.
func (e CorpusEntry) Options() (Options, error) {
	set, err := ParseMutations(e.Mutation)
	if err != nil {
		return Options{}, fmt.Errorf("%s: %w", e.Where, err)
	}
	return Options{Seed: e.Seed, Profile: e.Profile, Mutations: set}, nil
}

// corpusFields is the most fields a corpus line may have: seed, profile,
// and mutation.
const corpusFields = 3

// ReadCorpus parses every *.txt file in dir but GoldenFile, in file name
// order. A directory
// without corpus files is an error, so that a moved directory cannot make a
// test pass vacuously.
func ReadCorpus(dir string) ([]CorpusEntry, error) {
	files, err := filepath.Glob(filepath.Join(dir, "*.txt"))
	if err != nil {
		return nil, fmt.Errorf("corpus %s: %w", dir, err)
	}
	if len(files) == 0 {
		return nil, fmt.Errorf("no *.txt files in %s: %w", dir, ErrCorpus)
	}
	var out []CorpusEntry
	for _, name := range files {
		if filepath.Base(name) == GoldenFile {
			continue
		}
		body, err := os.ReadFile(filepath.Clean(name))
		if err != nil {
			return nil, fmt.Errorf("corpus: %w", err)
		}
		entries, err := parseCorpus(filepath.Base(name), body)
		if err != nil {
			return nil, err
		}
		out = append(out, entries...)
	}
	return out, nil
}

func parseCorpus(name string, body []byte) ([]CorpusEntry, error) {
	var out []CorpusEntry
	sc := bufio.NewScanner(bytes.NewReader(body))
	for line := 1; sc.Scan(); line++ {
		text, _, _ := strings.Cut(sc.Text(), "#")
		fields := strings.Fields(text)
		if len(fields) == 0 {
			continue
		}
		e, ok := parseEntry(fields)
		if !ok {
			return nil, fmt.Errorf("%s:%d: want <seed> [profile] [Mxx:Iy], got %q: %w", name, line, sc.Text(), ErrCorpus)
		}
		e.Where = name + ":" + strconv.Itoa(line)
		out = append(out, e)
	}
	if err := sc.Err(); err != nil {
		return nil, fmt.Errorf("%s: %w", name, err)
	}
	return out, nil
}

// parseEntry parses the fields of one corpus line.
func parseEntry(fields []string) (CorpusEntry, bool) {
	if len(fields) > corpusFields {
		return CorpusEntry{}, false
	}
	seed, err := strconv.ParseUint(fields[0], 10, 64)
	if err != nil {
		return CorpusEntry{}, false
	}
	e := CorpusEntry{Seed: seed}
	for _, f := range fields[1:] {
		m, inv, isMutation := strings.Cut(f, ":")
		switch {
		case isMutation && e.Mutation == "" && validMutation(m) && validInvariant(inv):
			e.Mutation, e.Expect = m, inv
		case !isMutation && e.Profile == "" && e.Mutation == "":
			e.Profile = f
		default:
			return CorpusEntry{}, false
		}
	}
	return e, true
}

func validMutation(s string) bool {
	_, err := mutation.ParseID(s)
	return err == nil
}

func validInvariant(s string) bool {
	rest, ok := strings.CutPrefix(s, "I")
	n, err := strconv.Atoi(rest)
	return ok && err == nil && n >= int(core.InvI1) && n <= int(core.InvI10)
}

// GoldenFile names the file of pinned run results in the seed directory. It
// has its own format, so ReadCorpus skips it.
const GoldenFile = "golden.txt"
