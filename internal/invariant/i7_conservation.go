package invariant

import (
	"fmt"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// conservation checks I7 at quiescence: total customer money equals the
// initial total learned from opening postings, every holds account is zero,
// and total settlement payables equal total settlement receivables (the
// receivable accounts go negative as credits are paid out, so the two
// balances sum to zero).
type conservation struct{}

// moneyTotals sums the bank views by account kind.
type moneyTotals struct {
	customers  core.Paise
	payable    core.Paise
	receivable core.Paise
	heldBank   core.NodeID
	held       core.Paise
}

func (conservation) final(s *snapshot, f *facts, r *reporter) {
	if !s.allBanks {
		return
	}
	var m moneyTotals
	for i, b := range s.views.Banks {
		m.addBank(core.BankNode(i), b)
	}
	switch {
	case m.held != 0:
		r.report(atAudit(core.InvI7, f, m.heldBank, 0, m.held), fmt.Sprintf(
			"Bank %s still holds %s INR at quiescence", m.heldBank, m.held))
	case m.customers != f.initial:
		r.report(atAudit(core.InvI7, f, 0, 0, m.customers-f.initial), fmt.Sprintf(
			"Customer money totals %s INR but opening balances total %s INR: %s",
			m.customers, f.initial, createdOrDestroyed(m.customers-f.initial)))
	case m.payable+m.receivable != 0:
		r.report(atAudit(core.InvI7, f, 0, 0, m.payable+m.receivable), fmt.Sprintf(
			"Settlement payables total %s INR but receivables total %s INR", m.payable, -m.receivable))
	}
}

// createdOrDestroyed describes a nonzero difference in money.
func createdOrDestroyed(diff core.Paise) string {
	if diff < 0 {
		return (-diff).String() + " INR destroyed"
	}
	return diff.String() + " INR created"
}

func (m *moneyTotals) addBank(node core.NodeID, b core.BankView) {
	b.Balances(func(a core.AccountID, balance core.Paise) {
		switch a.Kind() {
		case core.KindCustomer:
			m.customers += balance
		case core.KindHolds:
			if balance != 0 && m.held == 0 {
				m.heldBank, m.held = node, balance
			}
		case core.KindPayable:
			m.payable += balance
		case core.KindReceivable:
			m.receivable += balance
		case core.KindFunding, core.KindReserved:
		}
	})
}
