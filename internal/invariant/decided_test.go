package invariant

import (
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// TestI5CompletedAtCreditPosted: the PSP may report COMPLETED once the
// switch is at CREDIT_POSTED, whose only exit is COMPLETED (ADR 0024), and
// the audit accepts a PSP that holds COMPLETED while the switch is there.
func TestI5CompletedAtCreditPosted(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.submit(p)
	h.reserve(p)
	h.switchTo(p.txn, core.SwitchCreditPosted)
	h.pspTo(p.txn, p.key, p.fp, core.PSPCompleted)
	h.clientReply(core.MsgID(p.txn), p.key, p.txn, core.StatusCompleted)
	h.audit()
	h.expectNone()
}

// TestI5CreditUncertainIsNotDecided: CREDIT_UNCERTAIN can still end
// REVERSED, so COMPLETED reported from it is a violation (M19).
func TestI5CreditUncertainIsNotDecided(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.submit(p)
	h.reserve(p)
	h.switchTo(p.txn, core.SwitchCreditUncertain)
	h.clientReply(core.MsgID(p.txn), p.key, p.txn, core.StatusCompleted)
	h.expect(core.InvI5, "PSP reported COMPLETED for txn 1 while the switch is at CREDIT_UNCERTAIN")
}

// TestI5SwitchLeavesDecidedState: CREDIT_POSTED has decided COMPLETED, so
// a move from it to anything but COMPLETED is a violation.
func TestI5SwitchLeavesDecidedState(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.submit(p)
	h.reserve(p)
	h.switchTo(p.txn, core.SwitchCreditPosted)
	h.switchTo(p.txn, core.SwitchReversalPending)
	h.expect(core.InvI5, "Switch moved txn 1 from CREDIT_POSTED, decided COMPLETED, to REVERSAL_PENDING")
}

// TestI8WaitsForTheTerminalState: a PSP that holds COMPLETED while the
// switch is at CREDIT_POSTED is not settled; quiescence needs COMPLETED.
func TestI8WaitsForTheTerminalState(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.submit(p)
	h.reserve(p)
	h.switchTo(p.txn, core.SwitchCreditPosted)
	h.pspTo(p.txn, p.key, p.fp, core.PSPCompleted)
	if h.m.Settled() {
		t.Fatal("settled while the switch is at CREDIT_POSTED")
	}
}
