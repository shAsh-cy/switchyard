package invariant

import (
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
)

func TestI7MoneyCreated(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.submit(p)
	// A credit with no debit: consistent with every per-event rule, but it
	// creates money.
	h.post(bank2, p.txn, core.MsgCredit, sys(bank2, core.AcctReceivable), p.payee, p.amount)
	h.credits[p.txn] = creditRec{bank: bank2, st: core.CreditApplied, amt: p.amount}
	h.finish(p, core.SwitchCompleted, core.PSPCompleted)
	h.audit()
	h.expectNone()
	h.final()
	v := h.expect(core.InvI7, "Customer money totals 4500.00 INR but opening balances total 4000.00 INR: 500.00 INR created")
	if v.Amount != 500_00 {
		t.Fatalf("amount = %d", v.Amount)
	}
}

func TestI7HoldsRemain(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.submit(p)
	h.reserve(p)
	h.finish(p, core.SwitchFailed, core.PSPFailed)
	h.final()
	h.expect(core.InvI7, "Bank bank1 still holds 500.00 INR at quiescence")
}

func TestI7SettlementUnbalanced(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	h.complete(pay(1, 500_00))
	h.balances[sys(bank1, core.AcctPayable)] += 1
	h.balances[sys(bank1, core.AcctFunding)] -= 1
	v := h.runFinal(conservation{})
	expectFrom(t, v, core.InvI7, "Settlement payables total 500.01 INR but receivables total 500.00 INR")
}

func TestI8LivenessBoundExceeded(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	h.complete(pay(1, 500_00))
	p := pay(2, 500_00)
	h.submit(p)
	h.reserve(p)
	if h.m.Settled() {
		t.Fatal("txn 2 is open")
	}
	h.final()
	v := h.expect(core.InvI8,
		"Liveness bound exceeded: 1 payment not settled; txn 2 is DEBIT_RESERVED at the switch and PSP_SUBMITTED at the PSP")
	if v.Txn != 2 {
		t.Fatalf("txn = %d", v.Txn)
	}
}

func TestI8DisagreementIsUnsettled(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.reverse(p)
	// The PSP ends with another outcome than the switch; I5 reports it at the
	// transition, and the payment never counts as settled.
	h.pspTo(p.txn, p.key, p.fp, core.PSPCompleted)
	h.expect(core.InvI5, "out of terminal state PSP_REVERSED")
	if h.m.Settled() {
		t.Fatal("disagreeing outcomes are not settled")
	}
}

func TestI8AuditNonTerminalViews(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.complete(p)
	h.switches[p.txn] = core.SwitchCreditPosted
	v := h.runFinal(terminality{})
	expectFrom(t, v, core.InvI8, "Txn 1 is CREDIT_POSTED at the switch at quiescence")
	h.switches[p.txn] = core.SwitchCompleted
	h.psp[p.key] = pspRec{fp: p.fp, txn: p.txn, st: core.PSPPending}
	v = h.runFinal(terminality{})
	expectFrom(t, v, core.InvI8, "Txn 1 is PSP_PENDING at the PSP at quiescence")
}

func TestI9CompletedWithoutMovement(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.submit(p)
	h.finish(p, core.SwitchCompleted, core.PSPCompleted)
	h.final()
	v := h.expect(core.InvI9, "Txn 1 is COMPLETED at the switch but the debit is NONE, the credit is NONE, "+
		"and postings are reserve 0, commit 0, void 0, credit 0")
	if v.Node != core.NodeSwitch || v.Txn != 1 {
		t.Fatalf("violation fields = %+v", v)
	}
}

func TestI9ReversedWithCommit(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.complete(p)
	h.switches[p.txn] = core.SwitchReversed
	v := h.runFinal(outcomeAgreement{})
	expectFrom(t, v, core.InvI9, "Txn 1 is REVERSED at the switch but the debit is DEBIT_COMMITTED")
}

func TestI9FailedAfterReserve(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.submit(p)
	h.reserve(p)
	h.switchTo(p.txn, core.SwitchReversalPending)
	rb := p.payer.Bank()
	h.post(rb, p.txn, core.MsgDebitVoid, sys(rb, core.AcctHolds), p.payer, p.amount)
	h.debits[p.txn] = debitRec{bank: rb, st: core.DebitVoided, amt: p.amount}
	// The reversal is reported as FAILED: no money moved, but a hold was
	// placed and released, which FAILED denies.
	h.finish(p, core.SwitchFailed, core.PSPFailed)
	h.audit()
	h.expectNone()
	h.final()
	h.expect(core.InvI9, "Txn 1 is FAILED at the switch but the debit is DEBIT_VOIDED")
}

func TestI9FailedWithoutReserveHolds(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	h.fail(pay(1, 500_00))
	h.final()
	h.expectNone()
}
