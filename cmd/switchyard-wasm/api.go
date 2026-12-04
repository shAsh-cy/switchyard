// Command switchyard-wasm is the simulator for the browser. Built with
// GOOS=js GOARCH=wasm and the mutation tag (scripts/build-wasm.sh), it
// defines a global object `switchyard` with three functions:
//
//	switchyard.replay(seed, profile, mutations[, workload])
//	    -> {trace: Uint8Array, stateHash, events} or {error}
//	switchyard.hunt(start, step, maxMillis, profile, mutations[, workload])
//	    -> {seedsTried, events, nextSeed, found, seed, invariant, txn} or {error}
//	switchyard.version()
//	    -> {traceVersion, mutations, go}
//
// Seeds, transaction ids, and hashes cross the boundary as decimal or hex
// strings, because JavaScript numbers cannot hold every 64-bit value.
// Mutations are a comma-separated list such as "M09".
//
// The optional workload is an object {payments, accounts, banks,
// faultPhaseMs} of non-negative integers; a missing, undefined, or zero
// field selects the default, so omitting the object runs the default world.
// The fields mean what the CLI flags --payments, --accounts, --banks, and
// --fault-phase mean. A page that puts a run in its URL uses the query
// parameters seed, profile, mutations, payments, accounts, banks, and
// faultPhaseMs, with the same values, and omits a parameter that has its
// default. testdata/seeds/stories.txt lists the focused story runs in
// these terms.
//
// Everything below is glue: the world is assembled by cmd/internal/world,
// exactly as in the CLI.
package main

import (
	"fmt"
	"runtime"
	"strconv"
	"time"

	"github.com/shAsh-cy/switchyard/cmd/internal/world"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/mutation"
	"github.com/shAsh-cy/switchyard/internal/sim"
	"github.com/shAsh-cy/switchyard/internal/trace"
)

// workload is the optional workload argument of replay and hunt. Zero
// fields select the defaults.
type workload struct {
	payments, accounts, banks, faultPhaseMs int
}

// options parses the arguments shared by replay and hunt.
func options(profile, mutations string, w workload) (world.Options, error) {
	set, err := world.ParseMutations(mutations)
	if err != nil {
		return world.Options{}, err
	}
	if w.faultPhaseMs < 0 {
		return world.Options{}, fmt.Errorf("fault phase %d ms: %w", w.faultPhaseMs, world.ErrOptions)
	}
	o := world.Options{
		Profile: profile, Mutations: set,
		FaultPhase: core.Duration(w.faultPhaseMs) * core.Millisecond,
	}
	o.SetSize(world.Size{Payments: w.payments, AccountsPerBank: w.accounts, Banks: w.banks})
	return o, nil
}

func parseSeed(s string) (uint64, error) {
	v, err := strconv.ParseUint(s, 10, 64)
	if err != nil {
		return 0, fmt.Errorf("seed %q: %w", s, err)
	}
	return v, nil
}

// replay runs one seed in record mode and returns its trace.
func replay(seed, profile, mutations string, w workload) (world.Outcome, error) {
	opts, err := options(profile, mutations, w)
	if err != nil {
		return world.Outcome{}, err
	}
	if opts.Seed, err = parseSeed(seed); err != nil {
		return world.Outcome{}, err
	}
	opts.Mode = sim.ModeRecord
	return world.Run(opts)
}

// huntArgs are the arguments of one hunt slice.
type huntArgs struct {
	start, step        string
	maxMillis          int
	profile, mutations string
	workload           workload
	now                func() time.Time
}

// hunt runs check-mode seeds start, start+step, ... until a violation or
// until maxMillis of wall-clock time have passed. At least one seed runs.
func hunt(a huntArgs) (world.HuntResult, error) {
	opts, err := options(a.profile, a.mutations, a.workload)
	if err != nil {
		return world.HuntResult{}, err
	}
	start, err := parseSeed(a.start)
	if err != nil {
		return world.HuntResult{}, err
	}
	step, err := parseSeed(a.step)
	if err != nil {
		return world.HuntResult{}, err
	}
	deadline := a.now().Add(time.Duration(a.maxMillis) * time.Millisecond)
	return world.Hunt(world.HuntSlice{
		Base: opts, Start: start, Step: step,
		More: func() bool { return a.now().Before(deadline) },
	})
}

// versionInfo describes this build.
type versionInfo struct {
	traceVersion int
	mutations    bool
	goVersion    string
}

func version() versionInfo {
	return versionInfo{traceVersion: trace.Version, mutations: mutation.Enabled, goVersion: runtime.Version()}
}

// hex64 formats a hash as 0x followed by 16 hex digits, as the CLI does.
func hex64(v uint64) string {
	const width = 16
	s := strconv.FormatUint(v, width)
	for len(s) < width {
		s = "0" + s
	}
	return "0x" + s
}
