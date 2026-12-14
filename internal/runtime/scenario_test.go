package runtime_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/runtime"
)

const (
	scKey core.IdemKey     = 77
	scFP  core.Fingerprint = 78
	scTxn core.TxnID       = 5
)

var (
	scPayer = core.NewAccountID(core.BankNode(0), 20)
	scPayee = core.NewAccountID(core.BankNode(1), 21)
)

func pay() core.Message {
	return core.Message{Kind: core.MsgPay, Txn: scTxn, Key: scKey, Fingerprint: scFP, From: core.NodePSP, To: core.NodeSwitch,
		Payer: scPayer, Payee: scPayee, Amount: 100}
}

func msg(kind core.MsgKind, from, to core.NodeID) core.Message {
	return core.Message{Kind: kind, Txn: scTxn, From: from, To: to, Payer: scPayer, Payee: scPayee, Amount: 100}
}

func bound(t *testing.T, sc runtime.Scenario) *runtime.Scenarios {
	t.Helper()
	s := runtime.NewScenarios(16)
	if err := s.Expect(scKey, scFP, sc); err != nil {
		t.Fatal(err)
	}
	if out := s.Intercept(pay(), nil); len(out) != 1 || out[0] != pay() {
		t.Fatalf("Pay altered: %+v", out)
	}
	return s
}

func TestScenarioBeneficiaryDeclinesRewritesPayee(t *testing.T) {
	s := bound(t, runtime.ScenarioBeneficiaryDeclines)
	out := s.Intercept(msg(core.MsgCredit, core.NodeSwitch, core.BankNode(1)), nil)
	if len(out) != 1 || out[0].Payee != runtime.UnknownPayee(core.BankNode(1)) {
		t.Fatalf("Credit not rewritten: %+v", out)
	}
	if out[0].Payee.Bank() != scPayee.Bank() {
		t.Fatal("rewritten payee moved to another bank")
	}
	// The reserve is untouched.
	r := msg(core.MsgDebitReserve, core.NodeSwitch, core.BankNode(0))
	if out := s.Intercept(r, nil); len(out) != 1 || out[0] != r {
		t.Fatalf("reserve altered: %+v", out)
	}
}

func TestScenarioCreditTimeoutDeliversCancelFirst(t *testing.T) {
	s := bound(t, runtime.ScenarioCreditTimeout)
	credit := msg(core.MsgCredit, core.NodeSwitch, core.BankNode(1))
	if out := s.Intercept(credit, nil); len(out) != 0 {
		t.Fatalf("Credit delivered: %+v", out)
	}
	if out := s.Intercept(credit, nil); len(out) != 0 { // a retry is held too
		t.Fatalf("Credit retry delivered: %+v", out)
	}
	cancel := msg(core.MsgCreditCancel, core.NodeSwitch, core.BankNode(1))
	out := s.Intercept(cancel, nil)
	if len(out) != 2 || out[0].Kind != core.MsgCreditCancel || out[1] != credit {
		t.Fatalf("want cancel then the held credit, got %+v", out)
	}
}

func TestScenarioCreditResultLostDropsReplies(t *testing.T) {
	s := bound(t, runtime.ScenarioCreditResultLost)
	reply := msg(core.MsgCreditReply, core.BankNode(1), core.NodeSwitch)
	reply.Result = core.ResultCredited
	for range 3 {
		if out := s.Intercept(reply, nil); len(out) != 0 {
			t.Fatalf("CreditReply delivered: %+v", out)
		}
	}
	cancel := msg(core.MsgCancelReply, core.BankNode(1), core.NodeSwitch)
	if out := s.Intercept(cancel, nil); len(out) != 1 {
		t.Fatal("CancelReply dropped")
	}
}

func TestScenarioEndsWhenRemitterSettles(t *testing.T) {
	s := bound(t, runtime.ScenarioCreditResultLost)
	s.Intercept(msg(core.MsgCommitReply, core.BankNode(0), core.NodeSwitch), nil)
	reply := msg(core.MsgCreditReply, core.BankNode(1), core.NodeSwitch)
	if out := s.Intercept(reply, nil); len(out) != 1 {
		t.Fatal("scenario still active after the commit reply")
	}
}

// TestScenarioEndsOnEveryOutcome checks that the registry forgets a
// payment however it ends, including the paths without a commit or void
// reply: a declined reserve and a failure before any bank is contacted.
func TestScenarioEndsOnEveryOutcome(t *testing.T) {
	declined := msg(core.MsgReserveReply, core.BankNode(0), core.NodeSwitch)
	declined.Result = core.ResultDeclined
	failed := msg(core.MsgStatusReply, core.NodeSwitch, core.NodePSP)
	failed.Status = core.StatusFailed
	ends := map[string]core.Message{
		"commit":           msg(core.MsgCommitReply, core.BankNode(0), core.NodeSwitch),
		"void":             msg(core.MsgVoidReply, core.BankNode(0), core.NodeSwitch),
		"declined reserve": declined,
		"terminal status":  failed,
	}
	for name, end := range ends {
		s := bound(t, runtime.ScenarioCreditResultLost)
		if s.Pending() != 1 {
			t.Fatalf("%s: %d pending before the outcome", name, s.Pending())
		}
		s.Intercept(end, nil)
		if s.Pending() != 0 {
			t.Errorf("%s: scenario still registered after the outcome", name)
		}
	}
	pending := msg(core.MsgStatusReply, core.NodeSwitch, core.NodePSP)
	pending.Status = core.StatusPending
	s := bound(t, runtime.ScenarioCreditResultLost)
	s.Intercept(pending, nil)
	if s.Pending() != 1 {
		t.Error("a PENDING status ended the scenario")
	}
}

// TestScenarioCapacityCountsBoundPayments checks that a full registry
// refuses a new scenario instead of accepting it and running the payment
// without it.
func TestScenarioCapacityCountsBoundPayments(t *testing.T) {
	s := runtime.NewScenarios(1)
	if err := s.Expect(scKey, scFP, runtime.ScenarioCreditResultLost); err != nil {
		t.Fatal(err)
	}
	s.Intercept(pay(), nil)
	if err := s.Expect(scKey+1, scFP, runtime.ScenarioCreditResultLost); !errors.Is(err, runtime.ErrScenarioCapacity) {
		t.Fatalf("Expect with a bound payment filling the registry = %v, want ErrScenarioCapacity", err)
	}
	s.Intercept(msg(core.MsgCommitReply, core.BankNode(0), core.NodeSwitch), nil)
	if err := s.Expect(scKey+1, scFP, runtime.ScenarioCreditResultLost); err != nil {
		t.Fatalf("Expect after the payment settled = %v", err)
	}
}

func TestScenarioOtherPaymentsUntouched(t *testing.T) {
	s := bound(t, runtime.ScenarioCreditResultLost)
	other := msg(core.MsgCreditReply, core.BankNode(1), core.NodeSwitch)
	other.Txn = scTxn + 1
	if out := s.Intercept(other, nil); len(out) != 1 || out[0] != other {
		t.Fatalf("other payment altered: %+v", out)
	}
}

// TestScenarioBindsOnlyMatchingFingerprint checks that a request with the
// same key and another body cannot give the PSP's payment its scenario,
// and that requests with the same key and body share one registration
// until the last of them forgets it.
func TestScenarioBindsOnlyMatchingFingerprint(t *testing.T) {
	s := runtime.NewScenarios(16)
	if err := s.Expect(scKey, scFP+1, runtime.ScenarioCreditResultLost); err != nil {
		t.Fatal(err)
	}
	s.Intercept(pay(), nil)
	lost := msg(core.MsgCreditReply, core.BankNode(1), core.NodeSwitch)
	if out := s.Intercept(lost, nil); len(out) != 1 {
		t.Fatalf("a scenario registered with another fingerprint was bound: %+v", out)
	}
	s.Forget(scKey, scFP+1)

	for range 2 {
		if err := s.Expect(scKey, scFP, runtime.ScenarioCreditResultLost); err != nil {
			t.Fatal(err)
		}
	}
	s.Forget(scKey, scFP)
	if s.Pending() != 1 {
		t.Fatalf("pending = %d after one of two requests forgot, want 1", s.Pending())
	}
	s.Intercept(pay(), nil)
	if out := s.Intercept(lost, nil); len(out) != 0 {
		t.Fatalf("the shared registration was not bound: %+v", out)
	}
	s.Forget(scKey, scFP)
	if s.Pending() != 1 {
		t.Fatalf("pending = %d, want only the bound payment", s.Pending())
	}
}

func TestScenarioCapacityAndParse(t *testing.T) {
	s := runtime.NewScenarios(1)
	if err := s.Expect(1, scFP, runtime.ScenarioCreditTimeout); err != nil {
		t.Fatal(err)
	}
	if err := s.Expect(2, scFP, runtime.ScenarioCreditTimeout); !errors.Is(err, runtime.ErrScenarioCapacity) {
		t.Fatalf("err = %v", err)
	}
	s.Forget(1, scFP)
	if err := s.Expect(2, scFP, runtime.ScenarioCreditTimeout); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"none", "beneficiary_declines", "credit_timeout", "credit_result_lost"} {
		sc, ok := runtime.ParseScenario(name)
		if !ok || sc.String() != name {
			t.Errorf("round trip of %q gave %q", name, sc)
		}
	}
	if _, ok := runtime.ParseScenario("explode"); ok {
		t.Error("parsed an unknown scenario")
	}
}

func TestScenarioRestoreBindsTxn(t *testing.T) {
	s := runtime.NewScenarios(4)
	s.Restore(scTxn, runtime.ScenarioCreditResultLost)
	if out := s.Intercept(msg(core.MsgCreditReply, core.BankNode(1), core.NodeSwitch), nil); len(out) != 0 {
		t.Fatal("restored scenario not applied")
	}
}

func TestClientCorrelatesKeyWithTxn(t *testing.T) {
	c := runtime.NewClient()
	ch, stop := c.WatchKey(scKey, scFP)
	defer stop()
	// A refusal of a request with the same key and another body is not
	// this request's event.
	c.Deliver(&core.Message{Kind: core.MsgClientReply, Key: scKey, Fingerprint: scFP + 1, Status: core.StatusRejected})
	c.Intercept(pay(), nil)
	if ev := <-ch; ev.Txn != scTxn || ev.Replied || ev.Fingerprint != scFP {
		t.Fatalf("event = %+v", ev)
	}
	c.Deliver(&core.Message{Kind: core.MsgClientReply, Key: scKey, Fingerprint: scFP, Txn: scTxn, Status: core.StatusCompleted})
	if ev := <-ch; !ev.Replied || ev.Status != core.StatusCompleted {
		t.Fatalf("event = %+v", ev)
	}
	rch, rstop := c.WatchReply(9)
	defer rstop()
	c.Deliver(&core.Message{ID: 9, Kind: core.MsgOpenReply, Result: core.ResultOpened})
	if m := <-rch; m.Result != core.ResultOpened {
		t.Fatalf("reply = %+v", m)
	}
}

func transitionObs(node core.NodeID, txn core.TxnID, to core.StateCode) *runtime.Observation {
	return &runtime.Observation{Event: core.Event{Kind: core.EvTransition, Node: node, Txn: txn, StateTo: to},
		At: time.Unix(1, 0), Cause: runtime.Cause{Kind: runtime.CauseTimer, Timer: core.TimerCreditDeadline}}
}

func TestTrackerAwaitWakesOnTerminal(t *testing.T) {
	tr := runtime.NewTracker(8)
	done := make(chan runtime.Trail)
	go func() { done <- tr.Await(context.Background(), scTxn) }()
	tr.Record(transitionObs(core.NodeSwitch, scTxn, core.SwitchCreditUncertain.Code()))
	tr.Record(transitionObs(core.NodePSP, scTxn, core.PSPCompleted.Code()))
	got := <-done
	if got.Status() != core.StatusCompleted {
		t.Fatalf("status = %s", got.Status())
	}
	trail, _ := tr.Watch(scTxn)
	if len(trail.Transitions) != 1 || trail.Transitions[0].Cause != "timer CreditDeadline" {
		t.Fatalf("transitions = %+v", trail.Transitions)
	}
}

// TestTrackerAwaitSettledWakesOnSwitchTerminal checks that AwaitSettled
// returns on the switch's terminal transition, before the PSP holds it.
func TestTrackerAwaitSettledWakesOnSwitchTerminal(t *testing.T) {
	tr := runtime.NewTracker(8)
	done := make(chan runtime.Trail)
	go func() { done <- tr.AwaitSettled(context.Background(), scTxn) }()
	tr.Record(transitionObs(core.NodeSwitch, scTxn, core.SwitchInitiated.Code()))
	tr.Record(transitionObs(core.NodeSwitch, scTxn, core.SwitchFailed.Code()))
	got := <-done
	if got.Settled() != core.StatusFailed || got.Status() != core.StatusPending {
		t.Fatalf("settled = %s, status = %s", got.Settled(), got.Status())
	}
}

func TestTrailSettled(t *testing.T) {
	tests := []struct {
		name  string
		trail runtime.Trail
		want  core.PaymentStatus
	}{
		{"empty", runtime.Trail{}, core.StatusPending},
		{"switch pending", runtime.Trail{Transitions: []runtime.Transition{{State: core.SwitchDebitReserved},
			{State: core.SwitchCreditUncertain}}}, core.StatusPending},
		{"switch decided", runtime.Trail{Transitions: []runtime.Transition{{State: core.SwitchCreditPosted}}}, core.StatusCompleted},
		{"switch terminal", runtime.Trail{Transitions: []runtime.Transition{{State: core.SwitchReversalPending},
			{State: core.SwitchReversed}}}, core.StatusReversed},
		{"psp terminal", runtime.Trail{PSP: core.PSPReversed}, core.StatusReversed},
	}
	for _, tt := range tests {
		if got := tt.trail.Settled(); got != tt.want {
			t.Errorf("%s: Settled() = %s, want %s", tt.name, got, tt.want)
		}
	}
}

func TestTrailFinished(t *testing.T) {
	open := runtime.Trail{PSP: core.PSPCompleted, Transitions: []runtime.Transition{{State: core.SwitchCreditPosted}}}
	if open.Finished() || (&runtime.Trail{}).Finished() {
		t.Fatal("finished before the switch's terminal state")
	}
	done := runtime.Trail{Transitions: []runtime.Transition{{State: core.SwitchCreditPosted}, {State: core.SwitchCompleted}}}
	if !done.Finished() {
		t.Fatal("not finished at COMPLETED")
	}
}

func TestTrackerAwaitReturnsOnContextEnd(t *testing.T) {
	tr := runtime.NewTracker(8)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if got := tr.Await(ctx, scTxn); got.Status() != core.StatusPending {
		t.Fatalf("status = %s", got.Status())
	}
}

func TestTrackerEvictsOldest(t *testing.T) {
	tr := runtime.NewTracker(2)
	for txn := core.TxnID(1); txn <= 3; txn++ {
		tr.Record(transitionObs(core.NodeSwitch, txn, core.SwitchInitiated.Code()))
	}
	if trail, _ := tr.Watch(1); len(trail.Transitions) != 0 {
		t.Fatal("oldest trail kept beyond the limit")
	}
	if trail, _ := tr.Watch(3); len(trail.Transitions) != 1 {
		t.Fatal("newest trail lost")
	}
}
