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
	"time"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/mutation"
	"github.com/shAsh-cy/switchyard/internal/sim"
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
	// Size and FaultPhase select the workload size and the fault phase
	// (settings payments=, accounts=, banks=, fault-phase=); zero values
	// are the defaults.
	Size       Size
	FaultPhase core.Duration
	// Group forces grouped execution on or off (setting group=on or
	// group=off); the default groups as the profile says.
	Group sim.GroupMode
	// Story and Txn name a focused story run (settings story= and txn=):
	// the story it shows and the transaction that shows it. Runs ignore
	// them.
	Story string
	Txn   core.TxnID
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
	o := Options{Seed: e.Seed, Profile: e.Profile, Mutations: set, FaultPhase: e.FaultPhase, Group: e.Group}
	o.SetSize(e.Size)
	return o, nil
}

// corpusFields is the most positional fields a corpus line may have: seed,
// profile, and mutation. Settings (name=value) follow them.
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
			return nil, fmt.Errorf("%s:%d: want <seed> [profile] [Mxx:Iy] [name=value ...], got %q: %w",
				name, line, sc.Text(), ErrCorpus)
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
	positional := len(fields)
	for positional > 0 && strings.Contains(fields[positional-1], "=") {
		positional--
	}
	if positional == 0 || positional > corpusFields {
		return CorpusEntry{}, false
	}
	seed, err := strconv.ParseUint(fields[0], 10, 64)
	if err != nil {
		return CorpusEntry{}, false
	}
	e := CorpusEntry{Seed: seed}
	for _, f := range fields[positional:] {
		if !e.set(f) {
			return CorpusEntry{}, false
		}
	}
	for _, f := range fields[1:positional] {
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

// set applies one name=value setting, at most once each.
func (e *CorpusEntry) set(f string) bool {
	name, value, _ := strings.Cut(f, "=")
	n, numErr := strconv.ParseUint(value, 10, 31)
	num := int(n)
	ok := numErr == nil && num > 0
	switch name {
	case "payments":
		ok = ok && e.Size.Payments == 0
		e.Size.Payments = num
	case "accounts":
		ok = ok && e.Size.AccountsPerBank == 0
		e.Size.AccountsPerBank = num
	case "banks":
		ok = ok && e.Size.Banks == 0
		e.Size.Banks = num
	case "txn":
		ok = ok && e.Txn == 0
		e.Txn = core.TxnID(num)
	case "fault-phase":
		d, err := time.ParseDuration(value)
		ok = err == nil && d > 0 && e.FaultPhase == 0
		e.FaultPhase = core.Duration(d.Nanoseconds())
	case "group":
		m, err := ParseGroup(value)
		ok = err == nil && m != sim.GroupProfile && e.Group == sim.GroupProfile
		e.Group = m
	case "story":
		ok = value != "" && e.Story == "" && !strings.ContainsAny(value, ":=")
		e.Story = value
	default:
		ok = false
	}
	return ok
}

func validMutation(s string) bool {
	_, err := mutation.ParseID(s)
	return err == nil
}

func validInvariant(s string) bool {
	rest, ok := strings.CutPrefix(s, "I")
	n, err := strconv.Atoi(rest)
	return ok && err == nil && n >= int(core.InvI1) && n <= int(core.InvI11)
}

// GoldenFile names the file of pinned run results in the seed directory. It
// has its own format, so ReadCorpus skips it.
const GoldenFile = "golden.txt"
