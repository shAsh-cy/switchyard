package bank_test

import (
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
)

const window = 10 * core.Second

// retained returns a fixture whose bank prunes with a 10 s window.
func retained(t *testing.T) *fixture {
	t.Helper()
	f := newFixture(t)
	f.rig.Env.Config.Retention = window
	f.restart()
	f.rig.Reset()
	return f
}

func (f *fixture) at(s int64) { f.rig.Clock.T = core.Time(s * int64(core.Second)) }

func (f *fixture) fire() {
	f.t.Helper()
	if err := f.b.Fire(core.Timer{Kind: core.TimerPrune}); err != nil {
		f.t.Fatal(err)
	}
}

// keys returns the keys of space in the bank's storage.
func (f *fixture) keys(space core.Space) int {
	n := 0
	_ = f.rig.Store.Load(func(k core.Key, _ []byte) error {
		if k.Space == space {
			n++
		}
		return nil
	})
	return n
}

func (f *fixture) prunes() []core.Event {
	var out []core.Event
	for _, e := range f.rig.Obs.Take() {
		if e.Kind == core.EvPrune {
			out = append(out, e)
		}
	}
	return out
}

// TestBankPrunesSettledRecords commits a payment's debit and checks that
// the record and its inbox go only once no request has arrived for the
// window, that the ledger and journal stay, and that a restart does not
// bring the record back.
func TestBankPrunesSettledRecords(t *testing.T) {
	f := retained(t)
	reserve := req(core.MsgDebitReserve, core.MsgIDFor(txn, core.StepReserve))
	f.send(reserve)
	if armed := f.rig.Clock.Take(); len(armed) != 0 {
		t.Fatalf("a reserved debit armed %+v", armed)
	}
	f.send(req(core.MsgDebitCommit, core.MsgIDFor(txn, core.StepCommit)))
	if armed := f.rig.Clock.Take(); len(armed) != 1 || armed[0].Timer.Kind != core.TimerPrune {
		t.Fatalf("a committed debit armed %+v, want one prune timer", armed)
	}
	f.at(6)
	f.send(reserve) // a late duplicate, answered from the inbox
	f.at(10)
	f.fire()
	if d, _ := f.state(); d != core.DebitCommitted || len(f.prunes()) != 0 {
		t.Fatalf("pruned 4 s after the last request: debit %s", d)
	}
	balance, journal := f.balance(payable), f.rig.Store.Updates
	f.at(16)
	f.fire()
	p := f.prunes()
	if len(p) != 1 || p[0].Txn != txn || core.DebitState(p[0].StateFrom) != core.DebitCommitted || p[0].StateTo != 0 {
		t.Fatalf("prune events %+v", p)
	}
	if d, c := f.state(); d != core.DebitNone || c != core.CreditNone || f.keys(core.SpaceTxn) != 0 || f.keys(core.SpaceInbox) != 0 {
		t.Fatalf("after the prune: debit %s, credit %s, %d txn and %d inbox keys stored",
			d, c, f.keys(core.SpaceTxn), f.keys(core.SpaceInbox))
	}
	if f.balance(payable) != balance || f.rig.Store.Updates != journal+1 {
		t.Fatal("the prune changed a balance or wrote more than one batch")
	}
	f.restart()
	if d, _ := f.state(); d != core.DebitNone || f.balance(payable) != balance {
		t.Fatal("a restart brought the pruned record back or lost a balance")
	}
}

// TestBankKeepsReservations checks that a reserved debit is never pruned
// and that a restart settles the loaded records again.
func TestBankKeepsReservations(t *testing.T) {
	f := retained(t)
	f.send(req(core.MsgDebitReserve, core.MsgIDFor(txn, core.StepReserve)))
	other := req(core.MsgCreditCancel, core.MsgIDFor(txn+1, core.StepCancel))
	other.Txn = txn + 1
	f.send(other)
	f.rig.Clock.Take()
	f.at(100)
	f.restart()
	if armed := f.rig.Clock.Take(); len(armed) != 1 {
		t.Fatalf("recovery armed %+v, want one prune timer for the tombstone", armed)
	}
	f.at(109)
	f.fire()
	if len(f.prunes()) != 0 {
		t.Fatal("pruned a record 9 s after the recovery that settled it")
	}
	f.at(110)
	f.fire()
	if p := f.prunes(); len(p) != 1 || p[0].Txn != txn+1 || core.CreditState(p[0].StateTo) != core.CreditCancelled {
		t.Fatalf("prune events %+v, want the tombstone of txn %d", p, txn+1)
	}
	if d, _ := f.state(); d != core.DebitReserved {
		t.Fatalf("the reservation is %s after the prune", d)
	}
}
