package invariant

import (
	"fmt"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/trace"
)

// doubleEntry checks I1: every posting moves a positive amount between two
// accounts of the posting bank, so each bank's trial balance stays zero, and
// the mirror built from postings equals every bank's ledger. Money enters
// only through the first opening posting of each account, so customer money
// plus holds plus settlement payables minus settlement receivables (the
// balances of every account but the funding accounts) always equals the
// opening total: a posting out of a funding account that is not a first
// opening, or into one, breaks that identity and is a violation.
type doubleEntry struct{}

func (doubleEntry) observe(e *core.Event, f *facts, r *reporter) {
	if e.Kind != core.EvPosting {
		return
	}
	from, to, amount := e.Account, e.Account2, e.Amount
	switch {
	case amount <= 0:
		r.report(atEvent(core.InvI1, e, 0), fmt.Sprintf(
			"Posting of %s INR from %s to %s is not a positive amount", amount, trace.AccountName(from), trace.AccountName(to)))
	case from.Bank() != to.Bank():
		r.report(atEvent(core.InvI1, e, amount), fmt.Sprintf(
			"Posting moves %s INR from %s to %s, across two banks: the trial balances no longer sum to zero",
			amount, trace.AccountName(from), trace.AccountName(to)))
	case from.Bank() != e.Node:
		r.report(atEvent(core.InvI1, e, amount), fmt.Sprintf(
			"Bank %s posted %s INR between accounts of %s", e.Node, amount, from.Bank()))
	case from.Kind() == core.KindFunding || to.Kind() == core.KindFunding:
		checkFunding(e, f, r)
	default:
		checkOverflow(e, f, r)
	}
}

// checkFunding checks a posting that touches a funding account: it must be
// the first opening of its account.
func checkFunding(e *core.Event, f *facts, r *reporter) {
	from, to, amount := e.Account, e.Account2, e.Amount
	switch {
	case to.Kind() == core.KindFunding:
		r.report(atEvent(core.InvI1, e, amount), fmt.Sprintf(
			"Posting of %s INR from %s back into %s: %s INR destroyed",
			amount, trace.AccountName(from), trace.AccountName(to), amount))
	case !isOpening(e):
		r.report(atEvent(core.InvI1, e, amount), fmt.Sprintf(
			"%s posting of %s INR for txn %d comes out of %s instead of opening an account: %s INR created",
			e.Msg, amount, e.Txn, trace.AccountName(from), amount))
	case f.opened(to):
		r.report(atEvent(core.InvI1, e, amount), fmt.Sprintf(
			"Account %s is opened a second time with %s INR: %s INR created", trace.AccountName(to), amount, amount))
	default:
		checkOverflow(e, f, r)
	}
}

// checkOverflow reports a posting that would overflow either balance.
func checkOverflow(e *core.Event, f *facts, r *reporter) {
	from, to, amount := e.Account, e.Account2, e.Amount
	_, errFrom := f.balance(from).Sub(amount)
	_, errTo := f.balance(to).Add(amount)
	if errFrom != nil || errTo != nil {
		r.report(atEvent(core.InvI1, e, amount), fmt.Sprintf(
			"Posting of %s INR from %s to %s overflows an account balance", amount, trace.AccountName(from), trace.AccountName(to)))
	}
}

func (doubleEntry) audit(s *snapshot, f *facts, r *reporter) {
	for i, b := range s.views.Banks {
		if b == nil || r.failed() {
			continue
		}
		auditBankLedger(core.BankNode(i), b, f, r)
	}
	if s.allBanks && !r.failed() {
		auditIssued(s, f, r)
	}
}

// auditIssued checks the identity from the views: the balances of every
// account but the funding accounts sum to the opening total.
func auditIssued(s *snapshot, f *facts, r *reporter) {
	var total core.Paise
	for _, b := range s.views.Banks {
		b.Balances(func(a core.AccountID, balance core.Paise) {
			if a.Kind() != core.KindFunding {
				total += balance
			}
		})
	}
	if total != f.initial {
		r.report(atAudit(core.InvI1, f, 0, 0, total-f.initial), fmt.Sprintf(
			"Customer money, holds, and settlement balances total %s INR but opening balances total %s INR: %s",
			total, f.initial, createdOrDestroyed(total-f.initial)))
	}
}

// ledgerScan accumulates one bank's view for the I1 audit.
type ledgerScan struct {
	sum      core.Paise
	nonzero  int
	mismatch core.AccountID
	viewBal  core.Paise
	found    bool
}

func auditBankLedger(node core.NodeID, b core.BankView, f *facts, r *reporter) {
	var scan ledgerScan
	b.Balances(func(a core.AccountID, balance core.Paise) {
		scan.sum += balance
		if balance != 0 {
			scan.nonzero++
		}
		if !scan.found && (a.Bank() != node || f.balance(a) != balance) {
			scan.mismatch, scan.viewBal, scan.found = a, balance, true
		}
	})
	switch {
	case scan.sum != 0:
		r.report(atAudit(core.InvI1, f, node, 0, scan.sum), fmt.Sprintf(
			"Trial balance of %s is %s INR, not zero", node, scan.sum))
	case scan.found:
		mirror := f.balance(scan.mismatch)
		r.report(atAudit(core.InvI1, f, node, 0, scan.viewBal-mirror), fmt.Sprintf(
			"Account %s holds %s INR at %s but its observed postings sum to %s INR",
			trace.AccountName(scan.mismatch), scan.viewBal, node, mirror))
	case scan.nonzero != f.banks[node].nonzero:
		r.report(atAudit(core.InvI1, f, node, 0, 0), fmt.Sprintf(
			"Bank %s reports %d accounts with a nonzero balance but its observed postings give %d",
			node, scan.nonzero, f.banks[node].nonzero))
	}
}
