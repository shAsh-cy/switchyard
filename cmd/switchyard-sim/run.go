package main

import (
	"encoding/hex"
	"os"

	"github.com/shAsh-cy/switchyard/cmd/internal/world"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/sim"
	"github.com/shAsh-cy/switchyard/internal/trace"
)

// traceFileMode is the permission of trace files written by --record.
const traceFileMode = 0o600

// runSummary is the result of one run, for humans and for --json.
type runSummary struct {
	Seed           uint64           `json:"seed"`
	Profile        string           `json:"profile"`
	Mutations      string           `json:"mutations"`
	Events         uint64           `json:"events"`
	VirtualTimeNs  int64            `json:"virtualTimeNs"`
	Payments       int              `json:"payments"`
	StateHash      string           `json:"stateHash"`
	ProfileDigest  string           `json:"profileDigest"`
	ProfileSummary string           `json:"profileSummary"`
	TraceFile      string           `json:"traceFile,omitempty"`
	TraceSHA256    string           `json:"traceSha256,omitempty"`
	Workload       workloadSummary  `json:"workload"`
	Violation      *violationReport `json:"violation"`
}

// workloadSummary is the workload size and fault phase a run was asked for;
// 0 means the default. A page that replays the run passes these values to
// switchyard.replay (cmd/switchyard-wasm).
type workloadSummary struct {
	Payments     int   `json:"payments"`
	Accounts     int   `json:"accounts"`
	Banks        int   `json:"banks"`
	FaultPhaseMs int64 `json:"faultPhaseMs"`
}

func newRunSummary(opts world.Options, res sim.Result) runSummary {
	return runSummary{
		Seed: opts.Seed, Profile: opts.Profile, Mutations: world.MutationNames(opts.Mutations),
		Events: res.Events, VirtualTimeNs: int64(res.End), Payments: res.Payments,
		StateHash: world.Hex64(res.StateHash), ProfileDigest: world.Hex64(res.ProfileDigest),
		ProfileSummary: res.ProfileSummary,
		Workload: workloadSummary{
			Payments: opts.Payments, Accounts: opts.AccountsPerBank, Banks: opts.Banks,
			FaultPhaseMs: int64(opts.FaultPhase / core.Millisecond),
		},
	}
}

func (s *runSummary) violated() bool { return s.Violation != nil }

func (s *runSummary) print(w *textWriter) {
	w.printf("seed %d, profile %s", s.Seed, s.Profile)
	if s.Mutations != "" {
		w.printf(", mutations %s", s.Mutations)
	}
	w.printf("\n  %s\n", s.ProfileSummary)
	w.printf("  %d events, %d payments, %s virtual time\n", s.Events, s.Payments, trace.FormatTime(core.Time(s.VirtualTimeNs)))
	w.printf("  state hash %s\n", s.StateHash)
	if s.TraceFile != "" {
		w.printf("  trace %s, sha256 %s\n", s.TraceFile, s.TraceSHA256)
	}
	if s.Violation == nil {
		w.printf("no violation\n")
		return
	}
	s.Violation.print(w)
}

func cmdRun(args []string, e *env) int {
	fs := newFlagSet("run", "Run one seed in check mode and check every invariant.", e)
	var sf simFlags
	sf.registerSeed(fs)
	sf.register(fs)
	record := fs.String("record", "", "also record the run and write the trace to `FILE`")
	fs.StringVar(record, "trace", "", "same as --record")
	var format outputFormat
	registerJSON(fs, &format)
	if code, ok := parse(fs, args, e); !ok {
		return code
	}
	opts, err := sf.options()
	if err != nil {
		return fail(e, "run", err)
	}
	if *record != "" {
		opts.Mode = sim.ModeRecord
	}
	out, err := world.Run(opts)
	if err != nil {
		return fail(e, "run", err)
	}
	summary := newRunSummary(opts, out.Result)
	if *record != "" {
		if err := os.WriteFile(*record, out.Trace, traceFileMode); err != nil {
			return fail(e, "run", err)
		}
		sum := trace.Hash(out.Trace)
		summary.TraceFile, summary.TraceSHA256 = *record, hex.EncodeToString(sum[:])
	}
	if v := out.Result.Violation; v != nil {
		summary.Violation = investigate(opts, v, out.Trace)
	}
	return finish(e, "run", format, &summary)
}
