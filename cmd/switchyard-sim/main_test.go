package main

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/shAsh-cy/switchyard/cmd/internal/world"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/mutation"
	"github.com/shAsh-cy/switchyard/internal/sim"
	"github.com/shAsh-cy/switchyard/internal/trace"
)

const allKindsTrace = "../../testdata/trace/all_kinds.bin"

func runCLI(args ...string) (code int, stdout, stderr string) {
	var out, errOut bytes.Buffer
	code = run(args, newEnv(&out, &errOut))
	return code, out.String(), errOut.String()
}

func TestHelpAndUsageErrors(t *testing.T) {
	cases := []struct {
		args []string
		code int
		want string
	}{
		{nil, exitUsage, "Usage: switchyard-sim <command>"},
		{[]string{"help"}, exitOK, "mutation-table"},
		{[]string{"nope"}, exitUsage, `unknown command "nope"`},
		{[]string{"run", "--help"}, exitOK, "-record FILE"},
		{[]string{"run", "--help"}, exitOK, "same as --record"},
		{[]string{"run", "--bogus"}, exitUsage, "flag provided but not defined"},
		{[]string{"run", "extra"}, exitUsage, "unexpected arguments"},
		{[]string{"run", "--mutations", "M99"}, exitUsage, "unknown mutation"},
		{[]string{"run", "--liveness", "-1s"}, exitUsage, "must not be negative"},
		{[]string{"search"}, exitUsage, "give --count or --duration"},
		{[]string{"search", "--count", "5", "--workers", "0"}, exitUsage, "--workers must be at least 1"},
		{[]string{"bench", "--help"}, exitOK, "-duration duration"},
		{[]string{"replay", "--trace", allKindsTrace, "--seed", "4"}, exitUsage, "cannot be combined"},
		{[]string{"replay", "--txn", "x"}, exitUsage, "invalid value"},
		{[]string{"mutation-table", "--help"}, exitOK, "1 + i*1000000007"},
	}
	for _, c := range cases {
		code, stdout, stderr := runCLI(c.args...)
		if code != c.code || !strings.Contains(stdout+stderr, c.want) {
			t.Errorf("%q: exit %d, want %d; output does not contain %q:\n%s%s", c.args, code, c.code, c.want, stdout, stderr)
		}
	}
}

func TestMutationsNeedTheBuildTag(t *testing.T) {
	code, _, stderr := runCLI("run", "--mutations", "M04")
	if mutation.Enabled {
		return
	}
	if code != exitUsage || !strings.Contains(stderr, "not compiled into this binary") {
		t.Fatalf("exit %d: %s", code, stderr)
	}
}

func TestRepro(t *testing.T) {
	opts := world.Options{Seed: 123}
	if got := repro(opts); got != "switchyard-sim run --seed 123 --profile swarm" {
		t.Fatalf("repro = %q", got)
	}
	opts.Profile = "crashy"
	opts.Liveness = core.Duration(30 * time.Second)
	opts.FaultPhase = core.Duration(5 * time.Second)
	opts.Group = sim.GroupOn
	want := "switchyard-sim run --seed 123 --profile crashy --liveness 30s --fault-phase 5s --group on"
	if got := repro(opts); got != want {
		t.Fatalf("repro = %q, want %q", got, want)
	}
	if !mutation.Enabled {
		return
	}
	set, err := world.ParseMutations("M04")
	if err != nil {
		t.Fatal(err)
	}
	if got := repro(world.Options{Seed: 123, Profile: "swarm", Mutations: set}); got !=
		"switchyard-sim run --seed 123 --profile swarm --mutations M04" {
		t.Fatalf("repro = %q", got)
	}
}

func TestReplayTraceFile(t *testing.T) {
	code, stdout, stderr := runCLI("replay", "--trace", allKindsTrace)
	if code != exitViolation {
		t.Fatalf("exit %d, want %d (the trace holds a Violation record): %s", code, exitViolation, stderr)
	}
	for _, want := range []string{
		"seed 42, mutation bits 0x12",
		"#9 0.005000s bank1 Posting txn 7 DebitReserve 500.00 INR bank1/16 -> bank1/holds",
		"VIOLATION I5 stable outcomes at 0.012000s",
		"causal chain, root first:\n  #11 0.006000s switch Ignored",
		"  #17 0.012000s switch Transition",
		"reproduce: switchyard-sim replay --trace " + allKindsTrace,
	} {
		if !strings.Contains(stdout, want) {
			t.Errorf("output does not contain %q:\n%s", want, stdout)
		}
	}
}

func TestReplayTxnFilterJSON(t *testing.T) {
	code, stdout, stderr := runCLI("replay", "--trace", allKindsTrace, "--txn", "7", "--json")
	if code != exitViolation {
		t.Fatalf("exit %d: %s", code, stderr)
	}
	var r replaySummary
	if err := json.Unmarshal([]byte(stdout), &r); err != nil {
		t.Fatal(err)
	}
	if r.Records != 20 || len(r.Events) != 10 || r.Violation == nil || r.Violation.InvariantID != 5 {
		t.Fatalf("records %d events %d violation %+v", r.Records, len(r.Events), r.Violation)
	}
	for _, e := range r.Events {
		if e.Txn != 7 {
			t.Fatalf("event %d has txn %d", e.Seq, e.Txn)
		}
	}
	if len(r.Violation.Chain) != 3 || r.Violation.Chain[0].Seq != 11 || r.Violation.Chain[2].Seq != 18 {
		t.Fatalf("chain = %+v", r.Violation.Chain)
	}
}

func TestReplayRejectsBadTrace(t *testing.T) {
	code, _, stderr := runCLI("replay", "--trace", "main_test.go")
	if code != exitFailure || !strings.Contains(stderr, "invalid format") {
		t.Fatalf("exit %d: %s", code, stderr)
	}
}

func TestInvestigateUsesGivenTrace(t *testing.T) {
	r := trace.NewRecorder(trace.Header{Seed: 5}, 3)
	r.Observe(&core.Event{Seq: 1, Kind: core.EvSend, Node: core.NodePSP, Peer: core.NodeSwitch, Msg: core.MsgPay, Txn: 2})
	r.Observe(&core.Event{Seq: 2, Cause: 1, Kind: core.EvDeliver, Node: core.NodeSwitch, Peer: core.NodePSP, Msg: core.MsgPay, Txn: 2})
	r.Observe(&core.Event{Seq: 3, Cause: 2, Kind: core.EvTransition, Node: core.NodeSwitch, Txn: 2,
		StateTo: core.SwitchInitiated.Code()})
	v := core.Violation{Invariant: core.InvI5, Seq: 3, Time: 1500000, Node: core.NodeSwitch, Txn: 2,
		Detail: "Switch moved txn 2 out of terminal state COMPLETED to INITIATED (I5)"}
	rep := investigate(world.Options{Seed: 5}, &v, r.Bytes())
	var out bytes.Buffer
	w := &textWriter{w: &out}
	rep.print(w)
	want := "VIOLATION I5 stable outcomes at 0.001500s (event 3)\n" +
		"  Switch moved txn 2 out of terminal state COMPLETED to INITIATED (I5)\n" +
		"  node switch, txn 2, amount 0.00 INR\n" +
		"causal chain, root first:\n" +
		"  #1 0.000000s psp Send Pay to switch, txn 2\n" +
		"  #2 0.000000s switch Deliver Pay from psp, txn 2\n" +
		"  #3 0.000000s switch Transition txn 2 NONE -> INITIATED\n" +
		"reproduce: switchyard-sim run --seed 5 --profile swarm\n"
	if out.String() != want || w.err != nil || !rep.Confirmed {
		t.Fatalf("report:\n%s\nwant:\n%s", out.String(), want)
	}
}
