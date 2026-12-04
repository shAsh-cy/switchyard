package psp_test

import (
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// notification is the switch's unsolicited StatusReply for txn (ADR 0016).
func notification(st core.PaymentStatus) core.Message {
	return statusReply(st, core.StepNotify)
}

// notifyStatuses are every status a notification could carry. The switch
// sends only terminal ones; the others must be ignored.
var notifyStatuses = []core.PaymentStatus{
	core.StatusCompleted, core.StatusFailed, core.StatusReversed,
	core.StatusPending, core.StatusUnknown, core.StatusRejected,
}

var pspStateOf = map[core.PaymentStatus]core.PSPState{
	core.StatusCompleted: core.PSPCompleted, core.StatusFailed: core.PSPFailed, core.StatusReversed: core.PSPReversed,
}

// TestNotificationInEveryState is the notification column of the PSP state
// table (docs/PROTOCOL.md §6): a terminal notification moves PSP_SUBMITTED
// and PSP_PENDING to the terminal state and reports it to the client under
// the original request ID; in a terminal state, or with a status that is
// not terminal, it is ignored and nothing is sent.
func TestNotificationInEveryState(t *testing.T) {
	for _, st := range allStates {
		for _, ns := range notifyStatuses {
			t.Run(st.String()+"/"+ns.String(), func(t *testing.T) {
				f := newFixture(t)
				f.drive(st)
				m := notification(ns)
				if err := f.p.Handle(&m); err != nil {
					t.Fatal(err)
				}
				want := st
				if next, ok := pspStateOf[ns]; ok && !st.Terminal() {
					want = next
				}
				checkNotified(t, f, st, want)
				f.restart()
				if got := f.state(); got != want {
					t.Fatalf("after restart %s, want %s", got, want)
				}
			})
		}
	}
}

func checkNotified(t *testing.T, f *fixture, from, want core.PSPState) {
	t.Helper()
	if got := f.state(); got != want {
		t.Fatalf("state %s, want %s", got, want)
	}
	sent, events := f.rig.Net.Take(), f.rig.Obs.Take()
	if want == from {
		if len(sent) != 0 || len(events) != 1 || events[0].Kind != core.EvIgnored ||
			events[0].MsgID != core.MsgIDFor(txn, core.StepNotify) {
			t.Fatalf("ignored notification sent %+v, events %+v", sent, events)
		}
		return
	}
	expectClientReply(t, sent, clientID, statusOf[want], core.ReasonNone)
	if len(events) != 1 || events[0].Kind != core.EvTransition ||
		events[0].StateFrom != from.Code() || events[0].StateTo != want.Code() {
		t.Fatalf("events %+v", events)
	}
}

// TestNotificationUnknownTxn: a notification for a transaction the PSP does
// not own is ignored.
func TestNotificationUnknownTxn(t *testing.T) {
	f := newFixture(t)
	f.drive(core.PSPSubmitted)
	const other = core.TxnID(9)
	m := core.Message{
		ID: core.MsgIDFor(other, core.StepNotify), Txn: other, Kind: core.MsgStatusReply,
		From: core.NodeSwitch, To: core.NodePSP, Status: core.StatusCompleted,
	}
	if err := f.p.Handle(&m); err != nil {
		t.Fatal(err)
	}
	events := f.rig.Obs.Take()
	if f.state() != core.PSPSubmitted || len(f.rig.Net.Take()) != 0 || len(events) != 1 || events[0].Kind != core.EvIgnored {
		t.Fatalf("state %s events %+v", f.state(), events)
	}
}

// TestNotificationLostDuplicatedReordered covers the network faults a
// notification can meet. Lost: polling still finds the outcome. Duplicated
// or arriving after the poll answer: the second copy is ignored. Arriving
// before the Pay acknowledgement: the PSP settles without one, and the late
// PENDING answer to Pay is ignored.
func TestNotificationLostDuplicatedReordered(t *testing.T) {
	notified := input{name: "notified COMPLETED", msg: notification(core.StatusCompleted)}
	tests := []struct {
		name  string
		steps []input
	}{
		{"lost, poll answers", []input{inPending, inPoll, inCompleted}},
		{"duplicated", []input{inPending, notified, notified}},
		{"after the poll answer", []input{inPending, inPoll, inCompleted, notified}},
		{"before the Pay acknowledgement", []input{notified, inPending}},
		{"before the client deadline", []input{notified, inDeadline}},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			f := newFixture(t)
			f.drive(core.PSPSubmitted)
			for _, in := range tc.steps {
				f.apply(in)
			}
			if f.state() != core.PSPCompleted {
				t.Fatalf("state %s, want PSP_COMPLETED", f.state())
			}
			replies := 0
			for _, m := range f.rig.Net.Take() {
				if m.Kind == core.MsgClientReply {
					replies++
					if m.Status != core.StatusCompleted || m.ID != clientID {
						t.Fatalf("client reply %+v", m)
					}
				}
			}
			if replies != 1 {
				t.Fatalf("%d terminal client replies, want 1", replies)
			}
		})
	}
}

// TestPendingNotificationDoesNotAcknowledge: a notification is not an
// answer to Pay, so a non-terminal one must not stop the Pay re-sends.
func TestPendingNotificationDoesNotAcknowledge(t *testing.T) {
	f := newFixture(t)
	f.drive(core.PSPSubmitted)
	f.apply(input{name: "notified PENDING", msg: notification(core.StatusPending)})
	f.rig.Reset()
	f.apply(inPoll)
	if sent := f.rig.Net.Take(); len(sent) != 1 || sent[0].Kind != core.MsgPay {
		t.Fatalf("poll after a PENDING notification must re-send Pay: %+v", sent)
	}
}
