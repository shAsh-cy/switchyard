package bank_test

import (
	"testing"

	"pgregory.net/rapid"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/ledger"
)

// TestRandomRequestsKeepLedgerSafe sends random switch requests, duplicates,
// and fresh-id repeats in random order with random restarts. The ledger must
// stay balanced, never overdraw, apply each step at most once per
// transaction, never both commit and void a debit, and keep holds equal to
// the reservations still open.
func TestRandomRequestsKeepLedgerSafe(t *testing.T) {
	kinds := []core.MsgKind{core.MsgDebitReserve, core.MsgDebitCommit, core.MsgDebitVoid, core.MsgCredit, core.MsgCreditCancel}
	rapid.Check(t, func(rt *rapid.T) {
		f := newFixture(t)
		f.rig.Reset()
		posted := map[core.TxnID]map[core.MsgKind]core.Paise{}
		steps := rapid.IntRange(1, 60).Draw(rt, "steps")
		for i := 0; i < steps; i++ {
			k := rapid.SampledFrom(kinds).Draw(rt, "kind")
			id := core.TxnID(rapid.IntRange(1, 3).Draw(rt, "txn"))
			m := core.Message{
				ID: core.MsgIDFor(id, stepOf(k)), Txn: id, Kind: k, From: core.NodeSwitch, To: node,
				Amount: core.Paise(rapid.Int64Range(1, 15_000).Draw(rt, "amount")),
				Payer:  rapid.SampledFrom([]core.AccountID{payer, poor}).Draw(rt, "payer"),
				Payee:  rapid.SampledFrom([]core.AccountID{payee, foreign}).Draw(rt, "payee"),
			}
			if rapid.Bool().Draw(rt, "fresh id") {
				m.ID = fresh()
			}
			if rapid.IntRange(0, 9).Draw(rt, "restart") == 0 {
				f.restart()
			}
			f.send(m)
			for _, e := range f.rig.Obs.Take() {
				if e.Kind != core.EvPosting {
					continue
				}
				if posted[e.Txn] == nil {
					posted[e.Txn] = map[core.MsgKind]core.Paise{}
				}
				if _, dup := posted[e.Txn][e.Msg]; dup {
					rt.Fatalf("txn %d: %s posted twice", e.Txn, e.Msg)
				}
				posted[e.Txn][e.Msg] = e.Amount
			}
			checkLedger(rt, f, posted)
		}
		if err := ledger.VerifyJournal(f.rig.Store); err != nil {
			rt.Fatal(err)
		}
	})
}

func checkLedger(t *rapid.T, f *fixture, posted map[core.TxnID]map[core.MsgKind]core.Paise) {
	var sum core.Paise
	f.b.Balances(func(a core.AccountID, bal core.Paise) {
		sum += bal
		if k := a.Kind(); (k == core.KindCustomer || k == core.KindHolds) && bal < 0 {
			t.Fatalf("account %d negative: %d", uint64(a), bal)
		}
	})
	if sum != 0 {
		t.Fatalf("trial balance %d", sum)
	}
	var open core.Paise
	for id, p := range posted {
		reserved, ok := p[core.MsgDebitReserve]
		_, committed := p[core.MsgDebitCommit]
		_, voided := p[core.MsgDebitVoid]
		if (committed || voided) && !ok {
			t.Fatalf("txn %d resolved a debit it never reserved", id)
		}
		if committed && voided {
			t.Fatalf("txn %d both committed and voided", id)
		}
		if ok && !committed && !voided {
			open += reserved
		}
	}
	if h := f.balance(holds); h != open {
		t.Fatalf("holds %d, open reservations %d", h, open)
	}
}
