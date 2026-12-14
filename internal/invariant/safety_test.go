package invariant

import (
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// Each test feeds a hand-built event sequence that violates one invariant,
// or corrupts a view so that the invariant's auditor disagrees with its
// incremental checker. TestCorrectRunPassesEveryCheck is the satisfying
// sequence for all of them.

func TestI1PostingAcrossBanks(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	h.post(bank1, 1, core.MsgCredit, sys(bank1, core.AcctReceivable), cust(bank2, 17), 500_00)
	h.expect(core.InvI1, "Posting moves 500.00 INR from bank1/receivable to bank2/17, across two banks")
}

func TestI1NonPositiveAmount(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	h.post(bank1, 1, core.MsgDebitReserve, cust(bank1, 16), sys(bank1, core.AcctHolds), 0)
	h.expect(core.InvI1, "Posting of 0.00 INR from bank1/16 to bank1/holds is not a positive amount")
}

func TestI1PostingAtAnotherBank(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	h.post(bank2, 1, core.MsgDebitReserve, cust(bank1, 16), sys(bank1, core.AcctHolds), 1)
	h.expect(core.InvI1, "Bank bank2 posted 0.01 INR between accounts of bank1")
}

func TestI1Overflow(t *testing.T) {
	h := newHarness(t)
	// Each account is opened once; the funding account overflows on the
	// third opening.
	for _, n := range []uint64{16, 17, 18} {
		h.post(bank1, 0, core.MsgOpenAccount, sys(bank1, core.AcctFunding), cust(bank1, n), 1<<62)
	}
	h.expect(core.InvI1, "overflows an account balance")
}

func TestI1AuditMirrorDisagrees(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	h.complete(pay(1, 500_00))
	// The bank moved money without reporting the posting.
	h.balances[cust(bank2, 16)] -= 5_00
	h.balances[cust(bank2, 17)] += 5_00
	h.audit()
	v := h.expect(core.InvI1, "Account bank2/16 holds 995.00 INR at bank2 but its observed postings sum to 1000.00 INR")
	if v.Amount != -5_00 || v.Node != bank2 {
		t.Fatalf("violation fields = %+v", v)
	}
}

func TestI1AuditTrialBalance(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	h.balances[cust(bank1, 17)] += 1
	h.audit()
	h.expect(core.InvI1, "Trial balance of bank1 is 0.01 INR, not zero")
}

func TestI1AuditMissingAccount(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	// The view loses a funded account and its opening entry together.
	delete(h.balances, cust(bank2, 17))
	h.balances[sys(bank2, core.AcctFunding)] += opening
	h.audit()
	h.expect(core.InvI1, "Account bank2/funding holds")
}

func TestI2DoubleCredit(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.complete(p)
	h.post(bank2, p.txn, core.MsgCredit, sys(bank2, core.AcctReceivable), p.payee, p.amount)
	v := h.expect(core.InvI2, "Second Credit posting for txn 1 at bank2: 500.00 INR applied twice")
	if v.Txn != 1 || v.Amount != 500_00 {
		t.Fatalf("violation fields = %+v", v)
	}
}

func TestI2DoubleReserve(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.submit(p)
	h.reserve(p)
	h.post(bank1, p.txn, core.MsgDebitReserve, p.payer, sys(bank1, core.AcctHolds), p.amount)
	h.expect(core.InvI2, "Second DebitReserve posting for txn 1")
}

func TestI2AuditStateWithoutPosting(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.submit(p)
	// The bank reports a reserve whose posting was never observed.
	h.debits[p.txn] = debitRec{bank: bank1, st: core.DebitReserved, amt: p.amount}
	h.audit()
	h.expect(core.InvI2, "Banks report txn 1 in a state that implies 1 DebitReserve posting, but 0 were observed")
}

func TestI2AuditWaitsForEveryBank(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.submit(p)
	h.debits[p.txn] = debitRec{bank: bank1, st: core.DebitReserved, amt: p.amount}
	h.down[1] = true
	h.audit()
	h.expectNone()
}

func TestI3CreditAfterVoid(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.reverse(p)
	h.post(bank2, p.txn, core.MsgCredit, sys(bank2, core.AcctReceivable), p.payee, p.amount)
	v := h.expect(core.InvI3, "Credit applied after the debit was voided: 500.00 INR created (I3)")
	if v.Detail != "Credit applied after the debit was voided: 500.00 INR created (I3)" {
		t.Fatalf("detail = %q", v.Detail)
	}
	if v.Node != bank2 || v.Txn != 1 || v.Amount != 500_00 || v.Seq != h.seq {
		t.Fatalf("violation fields = %+v", v)
	}
}

func TestI3VoidAfterCredit(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.submit(p)
	h.reserve(p)
	h.post(bank2, p.txn, core.MsgCredit, sys(bank2, core.AcctReceivable), p.payee, p.amount)
	h.post(bank1, p.txn, core.MsgDebitVoid, sys(bank1, core.AcctHolds), p.payer, p.amount)
	h.expect(core.InvI3, "Debit voided after the credit was applied: 500.00 INR created")
}

func TestI3CommitBeforeCredit(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.submit(p)
	h.reserve(p)
	h.post(bank1, p.txn, core.MsgDebitCommit, sys(bank1, core.AcctHolds), sys(bank1, core.AcctPayable), p.amount)
	h.expect(core.InvI3, "Debit of 500.00 INR committed before its credit was applied")
}

func TestI3AuditCreditedAndVoided(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.reverse(p)
	h.credits[p.txn] = creditRec{bank: bank2, st: core.CreditApplied, amt: p.amount}
	v := h.runAuditor(atomicity{})
	expectFrom(t, v, core.InvI3, "Txn 1 is both credited at bank2 and voided at bank1: 500.00 INR created (I3)")
	// Through the Monitor the I2 auditor reports first: the credit state
	// implies a posting that was never observed.
	h.audit()
	h.expect(core.InvI2, "implies 1 Credit posting, but 0 were observed")
}

func TestI3AuditCommittedWithoutCredit(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.complete(p)
	if v := h.runAuditor(atomicity{}); v != nil {
		t.Fatalf("unexpected violation: %s", v.Detail)
	}
	h.credits[p.txn] = creditRec{bank: bank2, st: core.CreditCancelled, amt: p.amount}
	v := h.runAuditor(atomicity{})
	expectFrom(t, v, core.InvI3, "Txn 1 is committed at bank1 but its credit is CREDIT_CANCELLED")
}

func TestI4Overdraft(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, opening+1)
	h.submit(p)
	h.post(bank1, p.txn, core.MsgDebitReserve, p.payer, sys(bank1, core.AcctHolds), p.amount)
	v := h.expect(core.InvI4, "DebitReserve for txn 1 leaves account bank1/16 at -0.01 INR")
	if v.Amount != 1 {
		t.Fatalf("amount = %d", v.Amount)
	}
}

func TestI4HoldsOverdraft(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.submit(p)
	h.post(bank1, p.txn, core.MsgDebitVoid, sys(bank1, core.AcctHolds), p.payer, p.amount)
	h.expect(core.InvI4, "DebitVoid for txn 1 leaves account bank1/holds at -500.00 INR")
}

func TestI4ReceivableMayGoNegative(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	h.complete(pay(1, 500_00))
	h.audit()
	h.expectNone()
}

func TestI4AuditNegativeBalance(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	if v := h.runAuditor(noOverdraft{}); v != nil {
		t.Fatalf("unexpected violation: %s", v.Detail)
	}
	h.balances[cust(bank1, 16)] = -1
	h.balances[cust(bank1, 17)] = 2*opening + 1
	v := h.runAuditor(noOverdraft{})
	expectFrom(t, v, core.InvI4, "Account bank1/16 has a negative balance of -0.01 INR")
	// Through the Monitor the I1 auditor reports first, because the view
	// disagrees with the postings.
	h.audit()
	h.expect(core.InvI1, "Account bank1/16 holds -0.01 INR")
}

func TestI1DuplicateOpening(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	// The bank applies the opening of bank1/16 twice: money from nothing.
	h.post(bank1, 0, core.MsgOpenAccount, sys(bank1, core.AcctFunding), cust(bank1, 16), opening)
	v := h.expect(core.InvI1, "Account bank1/16 is opened a second time with 1000.00 INR: 1000.00 INR created")
	if v.Amount != opening {
		t.Fatalf("amount = %d", v.Amount)
	}
}

func TestI1CreditFromFunding(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 100_00)
	h.submit(p)
	h.reserve(p)
	bb := p.payee.Bank()
	h.post(bb, p.txn, core.MsgCredit, sys(bb, core.AcctFunding), p.payee, p.amount)
	h.expect(core.InvI1, "Credit posting of 100.00 INR for txn 1 comes out of bank2/funding instead of opening an account: 100.00 INR created")
}

func TestI1PostingIntoFunding(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	h.post(bank1, 0, core.MsgNone, cust(bank1, 16), sys(bank1, core.AcctFunding), 1)
	h.expect(core.InvI1, "back into bank1/funding: 0.01 INR destroyed")
}

func TestI1AuditIssuedTotal(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	h.complete(pay(1, 500_00))
	// The views hold 0.01 INR more customer money and 0.01 INR less in
	// funding than the postings: the trial balance still sums to zero.
	h.balances[cust(bank1, 16)] += 1
	h.balances[sys(bank1, core.AcctFunding)] -= 1
	var snap snapshot
	var r reporter
	snap.load(h.views(), &h.m.facts)
	auditIssued(&snap, &h.m.facts, &r)
	expectFrom(t, r.first, core.InvI1,
		"Customer money, holds, and settlement balances total 4000.01 INR but opening balances total 4000.00 INR: 0.01 INR created")
}
