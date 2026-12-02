package invariant

import (
	"fmt"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// noDoubleApply checks I2: reserve, commit, void, and credit each post at
// most once per transaction. The audit checks that the posting counts agree
// with the debit and credit states the banks report.
type noDoubleApply struct{}

func (noDoubleApply) observe(e *core.Event, f *facts, r *reporter) {
	if e.Kind != core.EvPosting || e.Txn == 0 {
		return
	}
	slot := slotByMsg[e.Msg]
	if slot == slotNone {
		return
	}
	if t := f.txns.get(uint64(e.Txn)); t != nil && t.posts[slot] > 0 {
		r.report(atEvent(core.InvI2, e, e.Amount), fmt.Sprintf(
			"Second %s posting for txn %d at %s: %s INR applied twice", slotNames[slot], e.Txn, e.Node, e.Amount))
	}
}

func (noDoubleApply) audit(s *snapshot, f *facts, r *reporter) {
	if !s.allBanks {
		return
	}
	check := func(id uint64) {
		if r.failed() || id == 0 {
			return
		}
		t := core.TxnID(id)
		want := expectedPosts(s.bankTxn(t))
		got := f.txn(t).posts
		for slot := slotReserve; slot < slotCount; slot++ {
			if want[slot] != got[slot] {
				r.report(atAudit(core.InvI2, f, 0, t, 0), fmt.Sprintf(
					"Banks report txn %d in a state that implies %s, but %d were observed",
					t, count(int(want[slot]), slotNames[slot]+" posting"), got[slot]))
				return
			}
		}
	}
	f.txns.each(func(id uint64, _ *txnFact) { check(id) })
	s.txns.each(func(id uint64, _ *bankTxn) { check(id) })
}

// expectedPosts returns the postings a transaction's bank states imply.
func expectedPosts(bt bankTxn) [slotCount]uint8 {
	var want [slotCount]uint8
	switch bt.debit {
	case core.DebitReserved:
		want[slotReserve] = 1
	case core.DebitCommitted:
		want[slotReserve], want[slotCommit] = 1, 1
	case core.DebitVoided:
		want[slotReserve], want[slotVoid] = 1, 1
	case core.DebitNone, core.DebitDeclined, core.DebitTombstone:
	}
	switch bt.credit {
	case core.CreditApplied:
		want[slotCredit] = 1
	case core.CreditNone, core.CreditDeclined, core.CreditCancelled:
	}
	return want
}
