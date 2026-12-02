package main

import (
	"errors"
	"time"
)

// errNotImplemented reports a subcommand whose implementation is not part of
// this build.
var errNotImplemented = errors.New("mutation-table is not implemented in this build")

// Defaults of the mutation-table flags, matching make mutation-table.
const (
	defaultSearches = 20
	defaultMaxSeeds = 200000
	defaultTimeout  = 60 * time.Second
)

func cmdMutationTable(args []string, e *env) int {
	fs := newFlagSet("mutation-table", "For each mutation, measure how many seeds and how much time search needs\n"+
		"to find it, and write docs/MUTATIONS.md and the UI's mutations.json.", e)
	fs.Int("searches", defaultSearches, "independent searches per mutation")
	fs.Uint64("max-seeds", defaultMaxSeeds, "seeds per search before giving up")
	fs.Duration("timeout", defaultTimeout, "wall-clock budget per search")
	fs.String("markdown", "", "write the Markdown table to `FILE`")
	fs.String("json", "", "write the JSON table to `FILE`")
	if code, ok := parse(fs, args, e); !ok {
		return code
	}
	return fail(e, "mutation-table", errNotImplemented)
}
