package invariant

import (
	"fmt"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/trace"
)

// noOverdraft checks I4: no customer available balance and no holds balance
// goes negative.
type noOverdraft struct{}

func (noOverdraft) observe(e *core.Event, f *facts, r *reporter) {
	if e.Kind != core.EvPosting {
		return
	}
	// Subtract and add wrap like the mirror does; I1 reports overflow.
	if after := f.balance(e.Account) - e.Amount; after < 0 && e.Account.NonNegative() {
		reportOverdraft(e, e.Account, after, r)
	} else if after := f.balance(e.Account2) + e.Amount; after < 0 && e.Account2.NonNegative() {
		reportOverdraft(e, e.Account2, after, r)
	}
}

func reportOverdraft(e *core.Event, a core.AccountID, after core.Paise, r *reporter) {
	r.report(atEvent(core.InvI4, e, -after), fmt.Sprintf(
		"%s for txn %d leaves account %s at %s INR", e.Msg, e.Txn, trace.AccountName(a), after))
}

func (noOverdraft) audit(s *snapshot, f *facts, r *reporter) {
	for i, b := range s.views.Banks {
		if b == nil || r.failed() {
			continue
		}
		node := core.BankNode(i)
		b.Balances(func(a core.AccountID, balance core.Paise) {
			if balance < 0 && a.NonNegative() {
				r.report(atAudit(core.InvI4, f, node, 0, -balance), fmt.Sprintf(
					"Account %s has a negative balance of %s INR", trace.AccountName(a), balance))
			}
		})
	}
}
