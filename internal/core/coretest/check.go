package coretest

import (
	"errors"
	"fmt"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/ledger"
	"github.com/shAsh-cy/switchyard/internal/core/ordered"
)

// ErrUnsafe reports a safety property broken in a World. The wrapping
// message names the invariant from docs/INVARIANTS.md.
var ErrUnsafe = errors.New("coretest: safety violated")

// SwitchState returns the switch's state for txn, or SwitchNone if the
// switch is down or has never seen it.
func (w *World) SwitchState(txn core.TxnID) core.SwitchState {
	st := core.SwitchNone
	if v, ok := w.Actor(core.NodeSwitch).(core.SwitchView); ok {
		v.Txns(func(id core.TxnID, s core.SwitchState) {
			if id == txn {
				st = s
			}
		})
	}
	return st
}

// PSPRecord is one PSP idempotency record.
type PSPRecord struct {
	Fingerprint core.Fingerprint
	Txn         core.TxnID
	State       core.PSPState
}

// PSPRecord returns the PSP's record for key and whether it exists.
func (w *World) PSPRecord(key core.IdemKey) (PSPRecord, bool) {
	var rec PSPRecord
	found := false
	if v, ok := w.Actor(core.NodePSP).(core.PSPView); ok {
		v.Requests(func(k core.IdemKey, fp core.Fingerprint, t core.TxnID, s core.PSPState) {
			if k == key {
				rec, found = PSPRecord{Fingerprint: fp, Txn: t, State: s}, true
			}
		})
	}
	return rec, found
}

// Balance returns the balance of account a at its bank.
func (w *World) Balance(a core.AccountID) core.Paise {
	var bal core.Paise
	if v, ok := w.Actor(a.Bank()).(core.BankView); ok {
		v.Balances(func(id core.AccountID, b core.Paise) {
			if id == a {
				bal = b
			}
		})
	}
	return bal
}

// BankTxn returns bank's debit and credit state for txn.
func (w *World) BankTxn(bank core.NodeID, txn core.TxnID) (core.DebitState, core.CreditState) {
	var d core.DebitState
	var c core.CreditState
	if v, ok := w.Actor(bank).(core.BankView); ok {
		v.Txns(func(id core.TxnID, ds core.DebitState, cs core.CreditState, _ core.Paise) {
			if id == txn {
				d, c = ds, cs
			}
		})
	}
	return d, c
}

// CheckSafety checks I1 (every bank's trial balance is zero and its journal
// verifies), I2 (at most one posting per transaction and step), I3 (no
// transaction both credited and voided, no commit without its credit), I4
// (no customer or holds balance below zero), and I5 (no observed switch
// transition out of a terminal state or from a decided state to one that
// reports another status).
//
// I2 and I3 are checked against the banks' journals rather than observed
// events, because a step whose commit is durable but whose Update reported
// a crash emits no events.
func (w *World) CheckSafety() error {
	seen := make(map[core.TxnID]*txnPostings)
	for i := 0; i < w.banks; i++ {
		if err := w.checkBank(core.BankNode(i), seen); err != nil {
			return err
		}
	}
	for _, id := range ordered.Keys(seen) {
		if err := seen[id].check(id); err != nil {
			return err
		}
	}
	for i := range w.Obs.Events {
		if err := checkSwitchMove(&w.Obs.Events[i]); err != nil {
			return err
		}
	}
	return nil
}

// checkSwitchMove checks one observed event for I5.
func checkSwitchMove(e *core.Event) error {
	if e.Kind != core.EvTransition || e.Node != core.NodeSwitch {
		return nil
	}
	from, to := core.SwitchState(e.StateFrom), core.SwitchState(e.StateTo)
	switch {
	case from.Terminal():
		return fmt.Errorf("I5: txn %d left terminal state %s: %w", e.Txn, from, ErrUnsafe)
	case from.Decided() && to.Status() != from.Status():
		return fmt.Errorf("I5: txn %d moved from %s, decided %s, to %s: %w", e.Txn, from, from.Status(), to, ErrUnsafe)
	}
	return nil
}

func (w *World) checkBank(id core.NodeID, seen map[core.TxnID]*txnPostings) error {
	store := w.nodes[id].store
	if err := ledger.VerifyJournal(store); err != nil {
		return fmt.Errorf("I1 at %s: %w: %w", id, ErrUnsafe, err)
	}
	err := store.Journal(func(_ uint64, rec []byte) error {
		var r ledger.Record
		if err := ledger.DecodeRecord(rec, &r); err != nil {
			return err
		}
		if r.Posting.Txn == 0 {
			return nil
		}
		p := seen[r.Posting.Txn]
		if p == nil {
			p = &txnPostings{}
			seen[r.Posting.Txn] = p
		}
		p.count[r.Posting.Kind]++
		return nil
	})
	if err != nil {
		return fmt.Errorf("coretest: journal of %s: %w", id, err)
	}
	return w.checkBalances(id)
}

func (w *World) checkBalances(id core.NodeID) error {
	v, ok := w.Actor(id).(core.BankView)
	if !ok {
		return nil
	}
	var sum core.Paise
	var bad error
	v.Balances(func(a core.AccountID, b core.Paise) {
		sum += b
		k := a.Kind()
		if (k == core.KindCustomer || k == core.KindHolds) && b < 0 && bad == nil {
			bad = fmt.Errorf("I4: account %d at %d: %w", uint64(a), int64(b), ErrUnsafe)
		}
	})
	if bad != nil {
		return bad
	}
	if sum != 0 {
		return fmt.Errorf("I1: %s trial balance %d: %w", id, int64(sum), ErrUnsafe)
	}
	return nil
}

type txnPostings struct {
	count [256]int // by request kind
}

func (p *txnPostings) check(txn core.TxnID) error {
	for _, k := range []core.MsgKind{core.MsgDebitReserve, core.MsgDebitCommit, core.MsgDebitVoid, core.MsgCredit} {
		if p.count[k] > 1 {
			return fmt.Errorf("I2: txn %d posted %s %d times: %w", txn, k, p.count[k], ErrUnsafe)
		}
	}
	credited := p.count[core.MsgCredit] > 0
	if credited && p.count[core.MsgDebitVoid] > 0 {
		return fmt.Errorf("I3: txn %d both credited and voided: %w", txn, ErrUnsafe)
	}
	if p.count[core.MsgDebitCommit] > 0 && !credited {
		return fmt.Errorf("I3: txn %d committed without its credit: %w", txn, ErrUnsafe)
	}
	return nil
}
