package invariant

import (
	"fmt"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// outcomeAgreement checks I9 at quiescence: COMPLETED means the debit was
// committed and the credit applied exactly once; REVERSED means no net
// movement; FAILED means nothing was reserved, credited, or posted.
type outcomeAgreement struct{}

func (outcomeAgreement) final(s *snapshot, f *facts, r *reporter) {
	if !s.allBanks || s.views.Switch == nil {
		return
	}
	s.switches.each(func(id uint64, st *switchTxn) {
		if r.failed() || !st.seen || !st.state.Terminal() {
			return
		}
		t := core.TxnID(id)
		bt := s.bankTxn(t)
		posts := f.txn(t).posts
		if outcomeHolds(st.state, bt, posts) {
			return
		}
		r.report(atAudit(core.InvI9, f, core.NodeSwitch, t, bt.amount), fmt.Sprintf(
			"Txn %d is %s at the switch but the debit is %s, the credit is %s, and postings are "+
				"reserve %d, commit %d, void %d, credit %d",
			t, st.state, bt.debit, bt.credit,
			posts[slotReserve], posts[slotCommit], posts[slotVoid], posts[slotCredit]))
	})
}

// outcomeHolds reports whether the bank states and posting counts match a
// terminal switch state.
func outcomeHolds(sw core.SwitchState, bt bankTxn, posts [slotCount]uint8) bool {
	if sw == core.SwitchCompleted {
		return bt.debit == core.DebitCommitted && bt.credit == core.CreditApplied &&
			posts == [slotCount]uint8{slotReserve: 1, slotCommit: 1, slotCredit: 1}
	}
	if sw == core.SwitchFailed {
		// FAILED is entered only before anything was reserved: on a
		// declined reserve or an invalid payment.
		return (bt.debit == core.DebitNone || bt.debit == core.DebitDeclined) &&
			bt.credit == core.CreditNone && posts == [slotCount]uint8{}
	}
	noHold := bt.debit != core.DebitReserved && bt.debit != core.DebitCommitted
	return noHold && bt.credit != core.CreditApplied &&
		posts[slotCommit] == 0 && posts[slotCredit] == 0 && posts[slotReserve] == posts[slotVoid]
}
