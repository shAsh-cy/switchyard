//go:build mutation

package switching_test

import (
	"errors"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/coretest"
	"github.com/shAsh-cy/switchyard/internal/core/mutation"
)

// mutated returns a fixture whose switch runs with mutation id enabled.
func mutated(t *testing.T, id mutation.ID) *fixture {
	t.Helper()
	set, err := mutation.New(id)
	if err != nil {
		t.Fatal(err)
	}
	f := newFixture(t)
	f.rig.Env.Mut = set
	f.restart()
	return f
}

// TestM02SplitsStateAndOutbox shows that a crash after the state commit
// leaves the old request in the outbox: after a restart the switch is in
// CREDIT_POSTED but re-sends Credit, and nothing ever sends DebitCommit.
func TestM02SplitsStateAndOutbox(t *testing.T) {
	f := mutated(t, mutation.M02)
	f.drive(core.SwitchDebitReserved)
	updates := f.rig.Store.Updates
	m := inCredited.msg
	if err := f.s.Handle(&m); err != nil {
		t.Fatal(err)
	}
	if got := f.rig.Store.Updates - updates; got != 2 {
		t.Fatalf("one transition made %d commits, want 2", got)
	}

	f = mutated(t, mutation.M02)
	f.drive(core.SwitchDebitReserved)
	f.rig.Store.CrashNext(coretest.CrashAfterApply)
	m = inCredited.msg
	if err := f.s.Handle(&m); !errors.Is(err, core.ErrCrashed) {
		t.Fatalf("err = %v", err)
	}
	f.rig.Reset()
	f.restart()
	if f.state() != core.SwitchCreditPosted {
		t.Fatalf("state after restart %s", f.state())
	}
	sent := f.rig.Net.Take()
	if len(sent) != 1 || sent[0].Kind != core.MsgCredit {
		t.Fatalf("recover sent %+v, want the stale Credit", sent)
	}
}

// TestM04AcceptsLateReserved shows that a RESERVED arriving after the
// reserve deadline resumes the payment although a void is outstanding.
func TestM04AcceptsLateReserved(t *testing.T) {
	f := mutated(t, mutation.M04)
	f.drive(core.SwitchReversalPending)
	f.apply(inReserved)
	if f.state() != core.SwitchDebitReserved {
		t.Fatalf("state %s, want DEBIT_RESERVED", f.state())
	}
	sent := f.rig.Net.Take()
	if len(sent) != 1 {
		t.Fatalf("sent %+v", sent)
	}
	checkRequest(t, sent[0], core.SwitchDebitReserved)
}

// TestM08RetryGetsFreshMsgID shows that a retry carries a new msg_id, so the
// bank cannot recognise it and the switch fences the bank's answer to it.
func TestM08RetryGetsFreshMsgID(t *testing.T) {
	f := mutated(t, mutation.M08)
	f.drive(core.SwitchInitiated)
	f.rig.Rand.V = 0xfeed
	if err := f.s.Fire(core.Timer{Txn: txn, Kind: core.TimerRetry}); err != nil {
		t.Fatal(err)
	}
	sent := f.rig.Net.Take()
	if len(sent) != 1 || sent[0].Kind != core.MsgDebitReserve {
		t.Fatalf("retry sent %+v", sent)
	}
	if sent[0].ID == core.MsgIDFor(txn, core.StepReserve) {
		t.Fatal("the retry kept the msg_id of the original request")
	}
	answer := reply(core.MsgReserveReply, core.ResultReserved)
	answer.ID = sent[0].ID
	if err := f.s.Handle(&answer); err != nil {
		t.Fatal(err)
	}
	if f.state() != core.SwitchInitiated {
		t.Fatalf("state %s: the answer to the retry was accepted", f.state())
	}
}

// TestM10RecoverArmsNoTimers shows that a restarted switch re-sends its
// outbox once but arms neither retries nor deadlines.
func TestM10RecoverArmsNoTimers(t *testing.T) {
	f := mutated(t, mutation.M10)
	f.drive(core.SwitchInitiated)
	f.restart()
	if sent := f.rig.Net.Take(); len(sent) != 1 {
		t.Fatalf("recover sent %+v, want the outbox entry", sent)
	}
	if armed := f.rig.Clock.Take(); len(armed) != 0 {
		t.Fatalf("recover armed %+v, want nothing", armed)
	}
}

// TestM11ReversalReportedFailed shows that a VOIDED result moves the switch
// to FAILED instead of REVERSED.
func TestM11ReversalReportedFailed(t *testing.T) {
	f := mutated(t, mutation.M11)
	f.drive(core.SwitchReversalPending)
	f.apply(inVoided)
	if f.state() != core.SwitchFailed {
		t.Fatalf("state %s, want FAILED", f.state())
	}
}

// TestM16NotifiesBeforeTerminalCommit shows that the notification leaves
// even when the deciding commit then fails: the PSP holds COMPLETED while
// the durable state, which the restarted switch reports, is DEBIT_RESERVED.
func TestM16NotifiesBeforeTerminalCommit(t *testing.T) {
	f := mutated(t, mutation.M16)
	f.drive(core.SwitchDebitReserved)
	f.rig.Store.CrashNext(coretest.CrashBeforeApply)
	m := inCredited.msg
	if err := f.s.Handle(&m); !errors.Is(err, core.ErrCrashed) {
		t.Fatalf("err = %v", err)
	}
	sent := f.rig.Net.Take()
	if len(sent) != 1 {
		t.Fatalf("failed deciding commit sent %+v, want the notification", sent)
	}
	checkNotification(t, sent[0], core.SwitchCreditPosted)
	f.restart()
	if f.state() != core.SwitchDebitReserved {
		t.Fatalf("state after restart %s, want DEBIT_RESERVED", f.state())
	}
}

// TestM19ReportsCompletedFromCreditUncertain shows that the switch notifies
// COMPLETED on entering CREDIT_UNCERTAIN and answers Status with it,
// although a CANCELLED reply can still reverse the payment.
func TestM19ReportsCompletedFromCreditUncertain(t *testing.T) {
	f := mutated(t, mutation.M19)
	f.drive(core.SwitchDebitReserved)
	f.apply(inCredDL)
	sent := f.rig.Net.Take()
	if len(sent) != 2 || sent[0].ID != core.MsgIDFor(txn, core.StepNotify) || sent[0].Status != core.StatusCompleted {
		t.Fatalf("CREDIT_UNCERTAIN sent %+v, want a COMPLETED notification first", sent)
	}
	f.apply(inStatus)
	if sent := f.rig.Net.Take(); len(sent) != 1 || sent[0].Status != core.StatusCompleted {
		t.Fatalf("Status answered %+v, want COMPLETED", sent)
	}
	f.apply(inCancelled)
	if f.state() != core.SwitchReversalPending {
		t.Fatalf("state %s after CANCELLED, want REVERSAL_PENDING", f.state())
	}
}
