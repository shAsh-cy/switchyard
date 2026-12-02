package coretest_test

import (
	"testing"

	"pgregory.net/rapid"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/bank"
	"github.com/shAsh-cy/switchyard/internal/core/coretest"
	"github.com/shAsh-cy/switchyard/internal/core/psp"
	"github.com/shAsh-cy/switchyard/internal/core/switching"
)

var (
	bankA   = core.BankNode(0)
	bankB   = core.BankNode(1)
	a1      = core.NewAccountID(bankA, core.FirstCustomerAccount)
	a2      = core.NewAccountID(bankA, core.FirstCustomerAccount+1)
	b1      = core.NewAccountID(bankB, core.FirstCustomerAccount)
	b2      = core.NewAccountID(bankB, core.FirstCustomerAccount+1)
	opening = core.Paise(10_000)
	genesis = core.Genesis{Accounts: []core.AccountSpec{
		{ID: a1, Opening: opening}, {ID: a2, Opening: opening},
		{ID: b1, Opening: opening}, {ID: b2, Opening: opening},
	}}
	roles = coretest.Roles{PSP: psp.Factory, Switch: switching.Factory, Bank: bank.Factory}
	long  = 30 * core.Second
)

func sys(n core.NodeID, number uint64) core.AccountID { return core.NewAccountID(n, number) }

func newWorld(t *testing.T) *coretest.World {
	t.Helper()
	w, err := coretest.NewWorld(roles, 2, genesis)
	if err != nil {
		t.Fatal(err)
	}
	return w
}

func advance(t *testing.T, w *coretest.World, d core.Duration) {
	t.Helper()
	if err := w.Advance(d); err != nil {
		t.Fatal(err)
	}
	if err := w.CheckSafety(); err != nil {
		t.Fatal(err)
	}
}

// outcome asserts the switch, the PSP, and the client agree on status.
func outcome(t *testing.T, w *coretest.World, key core.IdemKey, reqID core.MsgID, want core.SwitchState) core.TxnID {
	t.Helper()
	rec, ok := w.PSPRecord(key)
	if !ok {
		t.Fatalf("no PSP record for key %d", key)
	}
	if got := w.SwitchState(rec.Txn); got != want {
		t.Fatalf("switch state %s, want %s", got, want)
	}
	if rec.State.Code() != pspState(want).Code() {
		t.Fatalf("PSP state %s, want %s", rec.State, pspState(want))
	}
	var last core.Message
	for _, m := range w.Client {
		if m.Key == key && m.ID == reqID {
			last = m
		}
	}
	if last.Status != want.Status() || last.Txn != rec.Txn {
		t.Fatalf("client last heard %s for txn %d, want %s for %d", last.Status, last.Txn, want.Status(), rec.Txn)
	}
	return rec.Txn
}

func pspState(s core.SwitchState) core.PSPState {
	switch s {
	case core.SwitchCompleted:
		return core.PSPCompleted
	case core.SwitchFailed:
		return core.PSPFailed
	case core.SwitchReversed:
		return core.PSPReversed
	case core.SwitchNone, core.SwitchInitiated, core.SwitchDebitReserved, core.SwitchCreditPosted,
		core.SwitchCreditUncertain, core.SwitchReversalPending:
	}
	return core.PSPNone
}

func expectBalances(t *testing.T, w *coretest.World, want map[core.AccountID]core.Paise) {
	t.Helper()
	for a, bal := range want {
		if got := w.Balance(a); got != bal {
			t.Fatalf("account %d = %d, want %d", uint64(a), got, bal)
		}
	}
}

func TestHappyPath(t *testing.T) {
	w := newWorld(t)
	id := w.ClientPay(1, 11, 2_500, a1, b1)
	advance(t, w, long)
	outcome(t, w, 1, id, core.SwitchCompleted)
	expectBalances(t, w, map[core.AccountID]core.Paise{
		a1: opening - 2_500, b1: opening + 2_500,
		sys(bankA, core.AcctHolds): 0, sys(bankA, core.AcctPayable): 2_500, sys(bankB, core.AcctReceivable): -2_500,
	})
}

func TestInsufficientFundsFails(t *testing.T) {
	w := newWorld(t)
	id := w.ClientPay(1, 11, opening+1, a1, b1)
	advance(t, w, long)
	outcome(t, w, 1, id, core.SwitchFailed)
	expectBalances(t, w, map[core.AccountID]core.Paise{a1: opening, b1: opening, sys(bankA, core.AcctHolds): 0})
}

func TestUnknownPayeeReverses(t *testing.T) {
	w := newWorld(t)
	id := w.ClientPay(1, 11, 400, a1, core.NewAccountID(bankB, 99))
	advance(t, w, long)
	txn := outcome(t, w, 1, id, core.SwitchReversed)
	expectBalances(t, w, map[core.AccountID]core.Paise{a1: opening, sys(bankA, core.AcctHolds): 0})
	if d, _ := w.BankTxn(bankA, txn); d != core.DebitVoided {
		t.Fatalf("remitter debit state %s", d)
	}
}

func TestInvalidPayFailsWithoutBanks(t *testing.T) {
	w := newWorld(t)
	id := w.ClientPay(1, 11, 400, a1, core.NewAccountID(core.BankNode(5), 16))
	advance(t, w, long)
	outcome(t, w, 1, id, core.SwitchFailed)
	for _, m := range w.Sent {
		if m.To.IsBank() {
			t.Fatalf("switch contacted a bank: %+v", m)
		}
	}
}

func TestIntraBankPayment(t *testing.T) {
	w := newWorld(t)
	id := w.ClientPay(1, 11, 700, a1, a2)
	advance(t, w, long)
	txn := outcome(t, w, 1, id, core.SwitchCompleted)
	expectBalances(t, w, map[core.AccountID]core.Paise{
		a1: opening - 700, a2: opening + 700, sys(bankA, core.AcctPayable): 700, sys(bankA, core.AcctReceivable): -700,
	})
	if d, c := w.BankTxn(bankA, txn); d != core.DebitCommitted || c != core.CreditApplied {
		t.Fatalf("bank states %s/%s", d, c)
	}
}

func TestCreditLostThenCancelled(t *testing.T) {
	w := newWorld(t)
	w.Inject(coretest.Match{Kind: core.MsgCredit}, coretest.FaultDelay, 1)
	w.Inject(coretest.Match{Kind: core.MsgCredit}, coretest.FaultDrop, 1_000)
	id := w.ClientPay(1, 11, 900, a1, b1)
	advance(t, w, long)
	txn := outcome(t, w, 1, id, core.SwitchReversed)
	// The delayed original Credit now arrives and must be refused.
	w.Release()
	advance(t, w, long)
	if _, c := w.BankTxn(bankB, txn); c != core.CreditCancelled {
		t.Fatalf("beneficiary credit state %s", c)
	}
	expectBalances(t, w, map[core.AccountID]core.Paise{a1: opening, b1: opening, sys(bankB, core.AcctReceivable): 0})
	if !declined(w, core.MsgCreditReply, txn, core.ReasonTombstoned) {
		t.Fatal("late Credit was not refused with TOMBSTONED")
	}
}

func TestCreditReplyLostThenAlreadyCredited(t *testing.T) {
	w := newWorld(t)
	w.Inject(coretest.Match{Kind: core.MsgCreditReply}, coretest.FaultDrop, 1_000)
	id := w.ClientPay(1, 11, 900, a1, b1)
	advance(t, w, long)
	txn := outcome(t, w, 1, id, core.SwitchCompleted)
	expectBalances(t, w, map[core.AccountID]core.Paise{a1: opening - 900, b1: opening + 900})
	sawAlready := false
	for _, m := range w.Sent {
		sawAlready = sawAlready || (m.Txn == txn && m.Result == core.ResultAlreadyCredited)
	}
	if !sawAlready {
		t.Fatal("completion did not go through ALREADY_CREDITED")
	}
}

func TestReserveLostPastDeadline(t *testing.T) {
	w := newWorld(t)
	w.Inject(coretest.Match{Kind: core.MsgDebitReserve}, coretest.FaultDelay, 1)
	w.Inject(coretest.Match{Kind: core.MsgDebitReserve}, coretest.FaultDrop, 1_000)
	id := w.ClientPay(1, 11, 900, a1, b1)
	advance(t, w, long)
	txn := outcome(t, w, 1, id, core.SwitchReversed)
	if d, _ := w.BankTxn(bankA, txn); d != core.DebitTombstone {
		t.Fatalf("remitter debit state %s, want tombstone", d)
	}
	w.Release()
	advance(t, w, long)
	if d, _ := w.BankTxn(bankA, txn); d != core.DebitTombstone {
		t.Fatalf("late reserve changed the tombstone to %s", d)
	}
	if !declined(w, core.MsgReserveReply, txn, core.ReasonTombstoned) {
		t.Fatal("late reserve was not refused with TOMBSTONED")
	}
	expectBalances(t, w, map[core.AccountID]core.Paise{a1: opening, sys(bankA, core.AcctHolds): 0})
}

func declined(w *coretest.World, kind core.MsgKind, txn core.TxnID, why core.Reason) bool {
	for _, m := range w.Sent {
		if m.Kind == kind && m.Txn == txn && m.Result == core.ResultDeclined && m.Reason == why {
			return true
		}
	}
	return false
}

func TestDuplicateClientPay(t *testing.T) {
	w := newWorld(t)
	first := w.ClientPay(1, 11, 300, a1, b1)
	second := w.ClientPay(1, 11, 300, a1, b1)
	w.Inject(coretest.Match{Kind: core.MsgClientPay}, coretest.FaultDuplicate, 1)
	third := w.ClientPay(1, 11, 300, a1, b1)
	advance(t, w, long)
	txn := outcome(t, w, 1, first, core.SwitchCompleted)
	for _, m := range w.Client {
		if m.Txn != txn {
			t.Fatalf("reply for another txn: %+v", m)
		}
	}
	if !answered(w, second) || !answered(w, third) {
		t.Fatal("duplicate requests were not answered")
	}
	expectBalances(t, w, map[core.AccountID]core.Paise{a1: opening - 300, b1: opening + 300})
	w.ClientPay(1, 11, 300, a1, b1)
	advance(t, w, long)
	if last := w.Client[len(w.Client)-1]; last.Status != core.StatusCompleted || last.Txn != txn {
		t.Fatalf("repeat after completion answered %+v", last)
	}
}

func answered(w *coretest.World, id core.MsgID) bool {
	for _, m := range w.Client {
		if m.ID == id {
			return true
		}
	}
	return false
}

func TestKeyReuseRejected(t *testing.T) {
	w := newWorld(t)
	first := w.ClientPay(1, 11, 300, a1, b1)
	other := w.ClientPay(1, 12, 999, a1, b2)
	advance(t, w, long)
	outcome(t, w, 1, first, core.SwitchCompleted)
	for _, m := range w.Client {
		if m.ID == other && (m.Status != core.StatusRejected || m.Reason != core.ReasonIdemMismatch) {
			t.Fatalf("reuse answered %+v", m)
		}
	}
	if !answered(w, other) || w.SwitchState(2) != core.SwitchNone {
		t.Fatal("reuse created a transaction or went unanswered")
	}
	expectBalances(t, w, map[core.AccountID]core.Paise{b2: opening})
}

func TestSwitchCrashAfterCommitBeforeSend(t *testing.T) {
	for _, at := range []core.SwitchState{core.SwitchNone, core.SwitchInitiated, core.SwitchDebitReserved, core.SwitchCreditPosted} {
		t.Run(at.String(), func(t *testing.T) {
			w := newWorld(t)
			id := w.ClientPay(1, 11, 800, a1, b1)
			for w.SwitchState(1) != at {
				if !w.Step() {
					t.Fatalf("never reached %s", at)
				}
			}
			// The next switch commit is the transition out of at.
			w.CrashNext(core.NodeSwitch, coretest.CrashAfterApply)
			for len(w.Crashed) == 0 && w.Step() {
			}
			if len(w.Crashed) != 1 || w.Actor(core.NodeSwitch) != nil {
				t.Fatal("switch did not crash")
			}
			if err := w.Restart(core.NodeSwitch); err != nil {
				t.Fatal(err)
			}
			if w.SwitchState(1) == at {
				t.Fatal("commit before the crash was lost")
			}
			advance(t, w, long)
			outcome(t, w, 1, id, core.SwitchCompleted)
			expectBalances(t, w, map[core.AccountID]core.Paise{a1: opening - 800, b1: opening + 800})
		})
	}
}

func TestSwitchCrashBeforeCommit(t *testing.T) {
	w := newWorld(t)
	id := w.ClientPay(1, 11, 800, a1, b1)
	w.CrashNext(core.NodeSwitch, coretest.CrashBeforeApply)
	advance(t, w, core.Millisecond)
	if err := w.Restart(core.NodeSwitch); err != nil {
		t.Fatal(err)
	}
	if w.SwitchState(1) != core.SwitchNone {
		t.Fatal("a commit that did not apply left state")
	}
	advance(t, w, long)
	outcome(t, w, 1, id, core.SwitchCompleted)
}

func TestPSPCrashMidFlight(t *testing.T) {
	w := newWorld(t)
	id := w.ClientPay(1, 11, 600, a1, b1)
	for {
		if _, ok := w.PSPRecord(1); ok {
			break
		}
		w.Step()
	}
	w.Crash(core.NodePSP)
	advance(t, w, core.Second)
	if err := w.Restart(core.NodePSP); err != nil {
		t.Fatal(err)
	}
	advance(t, w, long)
	outcome(t, w, 1, id, core.SwitchCompleted)
	if rec, _ := w.PSPRecord(1); rec.Txn != 1 {
		t.Fatalf("restart allocated another txn: %d", rec.Txn)
	}
	expectBalances(t, w, map[core.AccountID]core.Paise{a1: opening - 600, b1: opening + 600})
}

func TestPSPCrashBeforeRecordIsDurable(t *testing.T) {
	w := newWorld(t)
	w.CrashNext(core.NodePSP, coretest.CrashBeforeApply)
	w.ClientPay(1, 11, 600, a1, b1)
	advance(t, w, core.Second)
	if err := w.Restart(core.NodePSP); err != nil {
		t.Fatal(err)
	}
	if _, ok := w.PSPRecord(1); ok {
		t.Fatal("record survived a commit that did not apply")
	}
	retry := w.ClientPay(1, 11, 600, a1, b1)
	advance(t, w, long)
	outcome(t, w, 1, retry, core.SwitchCompleted)
}

func TestClientDeadlineReportsPending(t *testing.T) {
	w := newWorld(t)
	w.Crash(bankA)
	id := w.ClientPay(1, 11, 600, a1, b1)
	advance(t, w, 4*core.Second)
	var heard []core.PaymentStatus
	for _, m := range w.Client {
		if m.ID == id {
			heard = append(heard, m.Status)
		}
	}
	if len(heard) != 1 || heard[0] != core.StatusPending {
		t.Fatalf("client heard %v before the outcome", heard)
	}
	if err := w.Heal(); err != nil {
		t.Fatal(err)
	}
	advance(t, w, long)
	outcome(t, w, 1, id, core.SwitchReversed)
}

// TestRandomFaultsKeepSafety runs payments under random drops, duplicates,
// delays, crashes, and timer orders. Safety (I1 to I5) must hold throughout,
// and after healing every payment must become terminal with the PSP in
// agreement, holds empty, and settlement payables matching receivables.
func TestRandomFaultsKeepSafety(t *testing.T) {
	kinds := []core.MsgKind{
		core.MsgPay, core.MsgStatus, core.MsgStatusReply, core.MsgDebitReserve, core.MsgReserveReply,
		core.MsgCredit, core.MsgCreditReply, core.MsgDebitCommit, core.MsgCommitReply,
		core.MsgDebitVoid, core.MsgVoidReply, core.MsgCreditCancel, core.MsgCancelReply, core.MsgClientPay,
	}
	accounts := []core.AccountID{a1, a2, b1, b2, core.NewAccountID(bankB, 77)}
	nodes := []core.NodeID{core.NodePSP, core.NodeSwitch, bankA, bankB}
	rapid.Check(t, func(rt *rapid.T) {
		w, err := coretest.NewWorld(roles, 2, genesis)
		if err != nil {
			rt.Fatal(err)
		}
		payments := rapid.IntRange(1, 6).Draw(rt, "payments")
		for i := 0; i < payments; i++ {
			w.ClientPay(core.IdemKey(i+1), 1, core.Paise(rapid.Int64Range(1, 12_000).Draw(rt, "amount")),
				rapid.SampledFrom(accounts).Draw(rt, "payer"), rapid.SampledFrom(accounts).Draw(rt, "payee"))
		}
		for i := rapid.IntRange(0, 6).Draw(rt, "faults"); i > 0; i-- {
			w.Inject(coretest.Match{Kind: rapid.SampledFrom(kinds).Draw(rt, "kind")},
				coretest.Fault(rapid.IntRange(1, 3).Draw(rt, "fault")), rapid.IntRange(1, 20).Draw(rt, "count"))
		}
		for i := rapid.IntRange(1, 30).Draw(rt, "rounds"); i > 0; i-- {
			switch rapid.IntRange(0, 5).Draw(rt, "action") {
			case 0:
				w.CrashNext(rapid.SampledFrom(nodes).Draw(rt, "crash"), coretest.CrashMode(rapid.IntRange(1, 2).Draw(rt, "mode")))
			case 1:
				w.Crash(rapid.SampledFrom(nodes).Draw(rt, "kill"))
			case 2:
				w.Release()
			default:
			}
			if err := w.Advance(core.Duration(rapid.Int64Range(0, int64(3*core.Second)).Draw(rt, "dt"))); err != nil {
				rt.Fatal(err)
			}
			if err := w.CheckSafety(); err != nil {
				rt.Fatal(err)
			}
		}
		if err := w.Heal(); err != nil {
			rt.Fatal(err)
		}
		if err := w.Advance(300 * core.Second); err != nil {
			rt.Fatal(err)
		}
		if err := w.CheckSafety(); err != nil {
			rt.Fatal(err)
		}
		checkQuiescent(rt, w, payments)
	})
}

func checkQuiescent(t *rapid.T, w *coretest.World, payments int) {
	for k := 1; k <= payments; k++ {
		rec, ok := w.PSPRecord(core.IdemKey(k))
		if !ok {
			// The ClientPay itself may have been lost; the client would retry.
			continue
		}
		st := w.SwitchState(rec.Txn)
		if !st.Terminal() || rec.State != pspState(st) {
			t.Fatalf("key %d txn %d: switch %s, PSP %s", k, rec.Txn, st, rec.State)
		}
	}
	var customers, payable, receivable core.Paise
	for _, b := range []core.NodeID{bankA, bankB} {
		if h := w.Balance(sys(b, core.AcctHolds)); h != 0 {
			t.Fatalf("%s holds %d at quiescence", b, h)
		}
		payable += w.Balance(sys(b, core.AcctPayable))
		receivable += w.Balance(sys(b, core.AcctReceivable))
	}
	for _, a := range []core.AccountID{a1, a2, b1, b2} {
		customers += w.Balance(a)
	}
	if customers != 4*opening || payable != -receivable {
		t.Fatalf("customers %d, payable %d, receivable %d", customers, payable, receivable)
	}
}
