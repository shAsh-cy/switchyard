package invariant

import (
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// prune emits the Prune events of the switch and both banks for p and
// drops their records from the model, as the actors would.
func (h *harness) prune(p payment) {
	sw := h.switches[p.txn]
	delete(h.switches, p.txn)
	h.emit(core.Event{Kind: core.EvPrune, Node: core.NodeSwitch, Txn: p.txn, StateTo: sw.Code()})
	if d, ok := h.debits[p.txn]; ok {
		delete(h.debits, p.txn)
		h.emit(core.Event{Kind: core.EvPrune, Node: d.bank, Txn: p.txn, StateFrom: d.st.Code()})
	}
	if c, ok := h.credits[p.txn]; ok {
		delete(h.credits, p.txn)
		h.emit(core.Event{Kind: core.EvPrune, Node: c.bank, Txn: p.txn, StateTo: c.st.Code()})
	}
}

// TestPrunedRecordsStillAudit prunes settled payments of every outcome and
// checks that the audits and the quiescence checks still pass, because the
// snapshot reads pruned records as they were.
func TestPrunedRecordsStillAudit(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	payments := []payment{pay(1, 100_00), pay(2, 200_00), pay(3, 300_00)}
	h.complete(payments[0])
	h.reverse(payments[1])
	h.fail(payments[2])
	for _, p := range payments {
		h.prune(p)
	}
	h.audit()
	h.final()
	h.expectNone()
}

// TestPrunedBankRecordComesBack checks that a bank applying a debit again
// after pruning its record breaks I2: the hold is posted twice.
func TestPrunedBankRecordComesBack(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 100_00)
	h.complete(p)
	h.prune(p)
	rb := p.payer.Bank()
	h.post(rb, p.txn, core.MsgDebitReserve, p.payer, sys(rb, core.AcctHolds), p.amount)
	h.expect(core.InvI2, "txn 1")
}

// TestPrunedSwitchRecordComesBack checks that a switch starting a pruned
// transaction again breaks I5.
func TestPrunedSwitchRecordComesBack(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 100_00)
	h.complete(p)
	h.prune(p)
	h.switchTo(p.txn, core.SwitchInitiated)
	h.expect(core.InvI5, "out of terminal state COMPLETED")
}

// TestFillLeavesALiveRecord checks that a record listed by its node again
// after a prune is audited as listed, not as pruned.
func TestFillLeavesALiveRecord(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 100_00)
	h.fail(p)
	h.prune(p)
	h.debits[p.txn] = debitRec{bank: p.payer.Bank(), st: core.DebitTombstone}
	var s snapshot
	s.load(h.views(), &h.m.facts)
	if bt := s.txns.get(uint64(p.txn)); bt == nil || bt.debit != core.DebitTombstone {
		t.Fatalf("snapshot holds %+v, want the listed tombstone", bt)
	}
	h.down[0] = true
	s = snapshot{}
	s.load(h.views(), &h.m.facts)
	if bt := s.txns.get(uint64(p.txn)); bt != nil && bt.seen {
		t.Fatalf("snapshot filled %+v from a bank that is down", bt)
	}
}
