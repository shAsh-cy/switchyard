package invariant

import (
	"fmt"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// atomicity checks I3: no transaction is both credited and voided, and a
// debit is committed only after its credit was applied.
type atomicity struct{}

func (atomicity) observe(e *core.Event, f *facts, r *reporter) {
	if e.Kind != core.EvPosting || e.Txn == 0 {
		return
	}
	posts := f.txn(e.Txn).posts
	switch slotByMsg[e.Msg] {
	case slotCredit:
		if posts[slotVoid] > 0 {
			r.report(atEvent(core.InvI3, e, e.Amount), fmt.Sprintf(
				"Credit applied after the debit was voided: %s INR created", e.Amount))
		}
	case slotVoid:
		if posts[slotCredit] > 0 {
			r.report(atEvent(core.InvI3, e, e.Amount), fmt.Sprintf(
				"Debit voided after the credit was applied: %s INR created", e.Amount))
		}
	case slotCommit:
		if posts[slotCredit] == 0 {
			r.report(atEvent(core.InvI3, e, e.Amount), fmt.Sprintf(
				"Debit of %s INR committed before its credit was applied", e.Amount))
		}
	case slotNone, slotReserve, slotCount:
	}
}

func (atomicity) audit(s *snapshot, f *facts, r *reporter) {
	if !s.allBanks {
		return
	}
	s.txns.each(func(id uint64, bt *bankTxn) {
		if r.failed() || !bt.seen {
			return
		}
		t := core.TxnID(id)
		if bt.credit == core.CreditApplied && bt.debit == core.DebitVoided {
			r.report(atAudit(core.InvI3, f, bt.creditBank, t, bt.amount), fmt.Sprintf(
				"Txn %d is both credited at %s and voided at %s: %s INR created", t, bt.creditBank, bt.debitBank, bt.amount))
		} else if bt.debit == core.DebitCommitted && bt.credit != core.CreditApplied {
			r.report(atAudit(core.InvI3, f, bt.debitBank, t, bt.amount), fmt.Sprintf(
				"Txn %d is committed at %s but its credit is %s", t, bt.debitBank, bt.credit))
		}
	})
}
