package invariant

import (
	"fmt"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/trace"
)

// doubleEntry checks I1: every posting moves a positive amount between two
// accounts of the posting bank, so each bank's trial balance stays zero, and
// the mirror built from postings equals every bank's ledger.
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
	default:
		_, errFrom := f.balance(from).Sub(amount)
		_, errTo := f.balance(to).Add(amount)
		if errFrom != nil || errTo != nil {
			r.report(atEvent(core.InvI1, e, amount), fmt.Sprintf(
				"Posting of %s INR from %s to %s overflows an account balance", amount, trace.AccountName(from), trace.AccountName(to)))
		}
	}
}

func (doubleEntry) audit(s *snapshot, f *facts, r *reporter) {
	for i, b := range s.views.Banks {
		if b == nil || r.failed() {
			continue
		}
		auditBankLedger(core.BankNode(i), b, f, r)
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
