package main

import (
	"errors"
	"fmt"
	"runtime"
	"strings"
	"time"

	"github.com/shAsh-cy/switchyard/cmd/internal/world"
	"github.com/shAsh-cy/switchyard/internal/core/mutation"
	"github.com/shAsh-cy/switchyard/tools/mutdiff"
)

// Defaults of the mutation-table flags, matching make mutation-table.
const (
	defaultSearches = 20
	defaultMaxSeeds = 200000
	defaultTimeout  = 60 * time.Second
)

// tableFlags are the flags of mutation-table.
type tableFlags struct {
	searches int
	maxSeeds uint64
	timeout  time.Duration
	workers  int
	// minDetected is the number of searches that must detect every
	// mutation not documented as undetected; 0 disables the check.
	minDetected int
	markdown    string
	json        string
	root        string
}

func (f *tableFlags) validate() error {
	switch {
	case !mutation.Enabled:
		return fmt.Errorf("mutation-table: %w", mutation.ErrDisabled)
	case f.searches < 1 || f.searches > maxSearches:
		return fmt.Errorf("%w: --searches must be between 1 and %d", errUsage, maxSearches)
	case f.maxSeeds < 1 || f.maxSeeds > searchStride:
		return fmt.Errorf("%w: --max-seeds must be between 1 and %d", errUsage, uint64(searchStride))
	case f.timeout <= 0:
		return fmt.Errorf("%w: --timeout must be positive", errUsage)
	case f.minDetected < 0 || f.minDetected > f.searches:
		return fmt.Errorf("%w: --min-detected must be between 0 and --searches", errUsage)
	case f.workers < 1:
		return fmt.Errorf("%w: --workers must be at least 1", errUsage)
	case f.markdown == "" && f.json == "":
		return fmt.Errorf("%w: give --markdown, --json, or both", errUsage)
	}
	return nil
}

func cmdMutationTable(args []string, e *env) int {
	fs := newFlagSet("mutation-table", "For each mutation, run independent searches from distinct starting seeds and\n"+
		"measure how many seeds and how much wall time each needs to find the bug.\n"+
		"Search i of every mutation starts at seed 1 + i*1000000007 and runs\n"+
		"consecutive seeds with the swarm profile. Writes docs/MUTATIONS.md and the\n"+
		"UI's mutations.json. Needs a binary built with -tags mutation.", e)
	var f tableFlags
	fs.IntVar(&f.searches, "searches", defaultSearches, "independent searches per mutation")
	fs.Uint64Var(&f.maxSeeds, "max-seeds", defaultMaxSeeds, "seeds per search before giving up")
	fs.DurationVar(&f.timeout, "timeout", defaultTimeout, "wall-clock budget per search; a seed already running finishes")
	fs.IntVar(&f.workers, "workers", runtime.NumCPU(), "number of searches run in parallel")
	fs.IntVar(&f.minDetected, "min-detected", 0,
		"fail unless every mutation not documented as undetected is detected in at least `N` searches")
	fs.StringVar(&f.markdown, "markdown", "", "write the Markdown report to `FILE`")
	fs.StringVar(&f.json, "json", "", "write the JSON table to `FILE`")
	fs.StringVar(&f.root, "root", ".", "repository root, for the hook diffs and the commit")
	if code, ok := parse(fs, args, e); !ok {
		return code
	}
	if err := f.validate(); err != nil {
		return fail(e, "mutation-table", err)
	}
	hooks, err := mutdiff.Extract(f.root)
	if err != nil {
		return fail(e, "mutation-table", err)
	}
	meta := newTableMeta(f.root, "switchyard-sim mutation-table "+strings.Join(args, " "))
	rows, err := measureAll(&f, hooks, e.stderr)
	if err != nil {
		return fail(e, "mutation-table", err)
	}
	if err := writeTable(&f, &meta, rows); err != nil {
		return fail(e, "mutation-table", err)
	}
	printTable(e.stdout, rows)
	if e.stdout.err != nil {
		return fail(e, "mutation-table", e.stdout.err)
	}
	if err := checkDetected(rows, f.minDetected); err != nil {
		return fail(e, "mutation-table", err)
	}
	return exitOK
}

// errDetection reports a mutation table that misses the --min-detected
// bar, or a mutation documented as undetected that a search detected.
var errDetection = errors.New("detection below the required level")

// checkDetected requires every mutation to be detected in at least min
// searches, except those that world.Undetected documents as undetected,
// which must not be detected at all so that the documentation stays true.
// min 0 disables the check.
func checkDetected(rows []mutationRow, minimum int) error {
	if minimum == 0 {
		return nil
	}
	var problems []string
	for i := range rows {
		r := &rows[i]
		name := r.hook.ID.Name()
		switch {
		case world.Undetected(r.hook.ID) && r.detected > 0:
			problems = append(problems, fmt.Sprintf("%s is documented as undetected but was detected in %d search(es)",
				name, r.detected))
		case !world.Undetected(r.hook.ID) && r.detected < minimum:
			problems = append(problems, fmt.Sprintf("%s detected in %d searches, want at least %d", name, r.detected, minimum))
		}
	}
	if len(problems) > 0 {
		return fmt.Errorf("%w: %s", errDetection, strings.Join(problems, "; "))
	}
	return nil
}
