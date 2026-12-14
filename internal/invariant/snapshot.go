package invariant

import (
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/sim"
)

// bankTxn is what the bank views report about one transaction, merged over
// every bank: the debit side from the remitter and the credit side from the
// beneficiary.
type bankTxn struct {
	debit      core.DebitState
	credit     core.CreditState
	debitBank  core.NodeID
	creditBank core.NodeID
	amount     core.Paise
	seen       bool
}

// switchTxn is the switch view's state of one transaction.
type switchTxn struct {
	state core.SwitchState
	seen  bool
}

// snapshot is a read of every live view, taken at the start of an audit. It
// reuses its tables between audits.
type snapshot struct {
	views sim.Views
	// allBanks is true when every bank view is present. Checks that combine
	// the debit and credit sides of a payment run only then, because the
	// other side may be held by a bank that is down.
	allBanks bool
	txns     table[bankTxn]
	switches table[switchTxn]
}

// load reads v into the snapshot, then adds the records the switch and the
// banks have pruned, as f recorded them.
func (s *snapshot) load(v sim.Views, f *facts) {
	s.views = v
	s.txns.reset()
	s.switches.reset()
	s.allBanks = true
	for i, b := range v.Banks {
		if b == nil {
			s.allBanks = false
			continue
		}
		s.loadBank(core.BankNode(i), b)
	}
	if v.Switch != nil {
		v.Switch.Txns(func(t core.TxnID, st core.SwitchState) {
			*s.switches.at(uint64(t)) = switchTxn{state: st, seen: true}
		})
	}
	s.fillPruned(f)
}

// fillPruned reads every pruned record as still holding the state it was
// pruned in, if the node that pruned it is up and its view does not list
// the transaction again. Pruning forgets a settled record on purpose
// (docs/adr/0023-prune-settled-records.md), so the auditors compare the
// rest of the run's state against what the record said. A record that
// comes back after its prune is not filled in: its own state is audited.
func (s *snapshot) fillPruned(f *facts) {
	if f.prunes == 0 {
		return
	}
	f.txns.each(func(id uint64, t *txnFact) {
		if t.swPruned && s.views.Switch != nil {
			if p := s.switches.at(id); !p.seen {
				*p = switchTxn{state: t.sw, seen: true}
			}
		}
		if t.prunedDebit != core.DebitNone && s.bankUp(t.debitAt) {
			s.fillDebit(id, t)
		}
		if t.prunedCredit != core.CreditNone && s.bankUp(t.creditAt) {
			s.fillCredit(id, t)
		}
	})
}

func (s *snapshot) fillDebit(id uint64, t *txnFact) {
	if bt := s.txns.at(id); bt.debit == core.DebitNone {
		bt.debit, bt.debitBank, bt.seen = t.prunedDebit, t.debitAt, true
		bt.amount = max(bt.amount, t.amount)
	}
}

func (s *snapshot) fillCredit(id uint64, t *txnFact) {
	if bt := s.txns.at(id); bt.credit == core.CreditNone {
		bt.credit, bt.creditBank, bt.seen = t.prunedCredit, t.creditAt, true
		bt.amount = max(bt.amount, t.amount)
	}
}

// bankUp reports whether the view of bank node is present.
func (s *snapshot) bankUp(node core.NodeID) bool {
	i := int(node - core.FirstBank)
	return i >= 0 && i < len(s.views.Banks) && s.views.Banks[i] != nil
}

func (s *snapshot) loadBank(node core.NodeID, b core.BankView) {
	b.Txns(func(t core.TxnID, d core.DebitState, c core.CreditState, amount core.Paise) {
		bt := s.txns.at(uint64(t))
		bt.seen = true
		bt.amount = amount
		if d != core.DebitNone {
			bt.debit, bt.debitBank = d, node
		}
		if c != core.CreditNone {
			bt.credit, bt.creditBank = c, node
		}
	})
}

// bankTxn returns the merged bank state of t, or the zero value.
func (s *snapshot) bankTxn(t core.TxnID) bankTxn {
	if p := s.txns.get(uint64(t)); p != nil {
		return *p
	}
	return bankTxn{}
}

// switchState returns the switch view's state of t and whether the view
// lists it.
func (s *snapshot) switchState(t core.TxnID) (core.SwitchState, bool) {
	if p := s.switches.get(uint64(t)); p != nil && p.seen {
		return p.state, true
	}
	return core.SwitchNone, false
}
