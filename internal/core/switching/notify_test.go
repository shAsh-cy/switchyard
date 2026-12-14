package switching_test

import (
	"errors"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/coretest"
)

// checkNotification checks that m is the switch's terminal notification
// for txn in state st (ADR 0016).
func checkNotification(t testing.TB, m core.Message, st core.SwitchState) {
	t.Helper()
	if m.Kind != core.MsgStatusReply || m.ID != core.MsgIDFor(txn, core.StepNotify) || m.Txn != txn ||
		m.From != core.NodeSwitch || m.To != core.NodePSP || m.Status != st.Status() || !m.Status.Terminal() {
		t.Fatalf("notification for %s = %+v", st, m)
	}
}

// decidingEdges are the transitions after which the switch reports a
// terminal status, from the state table: into FAILED and REVERSED, and into
// CREDIT_POSTED, which reports COMPLETED (ADR 0024).
var decidingEdges = []struct {
	from core.SwitchState
	in   input
}{
	{core.SwitchInitiated, inResDecl},
	{core.SwitchDebitReserved, inCredited},
	{core.SwitchCreditUncertain, inCredited},
	{core.SwitchCreditUncertain, inAlready},
	{core.SwitchReversalPending, inVoided},
}

// TestNotifyFollowsTerminalCommit: a deciding transition whose commit fails
// sends nothing, so the PSP never hears of an outcome that is not durable;
// after the restart the switch does not notify again (the hint is not
// recovered) and Status answers from the durable state.
func TestNotifyFollowsTerminalCommit(t *testing.T) {
	for _, e := range decidingEdges {
		for _, mode := range []coretest.CrashMode{coretest.CrashBeforeApply, coretest.CrashAfterApply} {
			t.Run(e.from.String()+"/"+e.in.name, func(t *testing.T) {
				f := newFixture(t)
				f.drive(e.from)
				f.rig.Store.CrashNext(mode)
				m := e.in.msg
				if err := f.s.Handle(&m); !errors.Is(err, core.ErrCrashed) {
					t.Fatalf("err = %v", err)
				}
				if sent := f.rig.Net.Take(); len(sent) != 0 {
					t.Fatalf("failed terminal commit sent %+v", sent)
				}
				f.restart()
				for _, m := range f.rig.Net.Take() {
					if m.ID == core.MsgIDFor(txn, core.StepNotify) {
						t.Fatalf("recover re-sent the notification %+v", m)
					}
				}
				q := status()
				if err := f.s.Handle(&q); err != nil {
					t.Fatal(err)
				}
				sent := f.rig.Net.Take()
				if len(sent) != 1 || sent[0].Status != f.state().Status() {
					t.Fatalf("status after restart %+v, state %s", sent, f.state())
				}
			})
		}
	}
}

// TestNotifyOncePerTerminalState: duplicates of the result that decided
// the payment are ignored and do not notify again; neither do Pay or
// Status, which are answered with the poll's own msg_id, nor the move from
// CREDIT_POSTED to COMPLETED, which reports the same status.
func TestNotifyOncePerTerminalState(t *testing.T) {
	for _, e := range decidingEdges {
		t.Run(e.from.String()+"/"+e.in.name, func(t *testing.T) {
			f := newFixture(t)
			f.drive(e.from)
			f.apply(e.in)
			f.rig.Reset()
			for _, in := range []input{e.in, inPay, inStatus, e.in, inCommitted} {
				f.apply(in)
			}
			for _, m := range f.rig.Net.Take() {
				if m.ID == core.MsgIDFor(txn, core.StepNotify) {
					t.Fatalf("second notification %+v", m)
				}
			}
		})
	}
}
