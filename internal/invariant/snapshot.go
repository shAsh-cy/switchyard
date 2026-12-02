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

// load reads v into the snapshot.
func (s *snapshot) load(v sim.Views) {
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
