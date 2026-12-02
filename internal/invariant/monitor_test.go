package invariant

import (
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// TestCorrectRunPassesEveryCheck runs every outcome of the protocol and
// requires every incremental check, audit, and quiescence check to pass.
func TestCorrectRunPassesEveryCheck(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	h.audit()
	h.complete(pay(1, 500_00))
	h.reverse(pay(2, 250_00))
	h.fail(pay(3, 5_000_000_00))
	intra := pay(4, 10_00)
	intra.payee = cust(bank1, 17)
	h.complete(intra)
	h.audit()
	if !h.m.Settled() {
		t.Fatal("all payments are terminal, Settled must be true")
	}
	h.final()
	h.expectNone()
}

func TestAuditSkipsBanksThatAreDown(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	h.complete(pay(1, 500_00))
	h.down[1] = true
	h.audit()
	h.expectNone()
}

func TestSettledTracksOpenPayments(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	if !h.m.Settled() {
		t.Fatal("no payments: settled")
	}
	p := pay(1, 500_00)
	h.submit(p)
	if h.m.Settled() {
		t.Fatal("submitted payment: not settled")
	}
	h.reserve(p)
	h.switchTo(p.txn, core.SwitchReversalPending)
	rb := p.payer.Bank()
	h.post(rb, p.txn, core.MsgDebitVoid, sys(rb, core.AcctHolds), p.payer, p.amount)
	h.debits[p.txn] = debitRec{bank: rb, st: core.DebitVoided, amt: p.amount}
	h.switchTo(p.txn, core.SwitchReversed)
	if h.m.Settled() {
		t.Fatal("PSP not terminal yet: not settled")
	}
	h.pspTo(p.txn, p.key, p.fp, core.PSPReversed)
	if !h.m.Settled() {
		t.Fatal("terminal at both: settled")
	}
	h.final()
	h.expectNone()
}

func TestFirstViolationIsKept(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	first := h.post(bank1, 1, core.MsgDebitReserve, cust(bank1, 16), sys(bank2, core.AcctHolds), 1)
	h.post(bank1, 2, core.MsgDebitReserve, cust(bank1, 16), sys(bank1, core.AcctHolds), -1)
	v := h.expect(core.InvI1, "across two banks")
	if v.Seq != first.Seq || v.Time != first.Time || v.Node != bank1 || v.Txn != 1 || v.Amount != 1 {
		t.Fatalf("violation fields = %+v", v)
	}
	h.audit()
	h.final()
	h.expect(core.InvI1, "across two banks")
}

func TestSparseIdentifiers(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1<<40, 500_00)
	p.key = 1 << 62
	p.payer = cust(bank1, 1<<30)
	h.post(bank1, 0, core.MsgOpenAccount, sys(bank1, core.AcctFunding), p.payer, opening)
	h.complete(p)
	h.audit()
	h.final()
	h.expectNone()
	h.post(bank2, p.txn, core.MsgCredit, sys(bank2, core.AcctReceivable), p.payee, p.amount)
	h.expect(core.InvI2, "Second Credit posting")
}

// TestObserveDoesNotAllocate replays a steady-state event mix against a
// Monitor whose tables have already grown, and requires zero allocations.
func TestObserveDoesNotAllocate(t *testing.T) {
	m := New()
	const txns = 512
	events := steadyStateEvents(txns)
	for i := range events {
		m.Observe(&events[i])
	}
	if v := m.Violation(); v != nil {
		t.Fatalf("unexpected violation: %s", v.Detail)
	}
	// Status traffic for existing transactions touches every checker without
	// changing the outcome.
	poll := []core.Event{
		{Kind: core.EvSend, Node: core.NodePSP, Peer: core.NodeSwitch, Msg: core.MsgStatus, Txn: 7},
		{Kind: core.EvDeliver, Node: core.NodeSwitch, Peer: core.NodePSP, Msg: core.MsgStatus, Txn: 7},
		{Kind: core.EvSend, Node: core.NodeClient, Peer: core.NodePSP, Msg: core.MsgClientStatus, MsgID: 9, Account: 9},
		{Kind: core.EvSend, Node: core.NodePSP, Peer: core.NodeClient, Msg: core.MsgClientReply, MsgID: 9,
			Account: 1007, Txn: 7, StateTo: core.StateCode(core.StatusCompleted)},
		{Kind: core.EvTimer, Node: core.NodePSP, Txn: 7, Result: core.Result(core.TimerStatusPoll)},
	}
	seq := uint64(len(events))
	allocs := testing.AllocsPerRun(100, func() {
		for i := range poll {
			seq++
			poll[i].Seq = seq
			m.Observe(&poll[i])
		}
	})
	if allocs != 0 {
		t.Fatalf("allocations per run = %v, want 0", allocs)
	}
	if v := m.Violation(); v != nil {
		t.Fatalf("unexpected violation: %s", v.Detail)
	}
}

// steadyStateEvents builds n completed payments between two banks.
func steadyStateEvents(n int) []core.Event {
	var ev []core.Event
	add := func(e core.Event) {
		e.Seq = uint64(len(ev) + 1)
		ev = append(ev, e)
	}
	payer, payee := cust(bank1, 16), cust(bank2, 17)
	add(core.Event{Kind: core.EvPosting, Node: bank1, Msg: core.MsgOpenAccount,
		Account: sys(bank1, core.AcctFunding), Account2: payer, Amount: core.Paise(n) * 100})
	for i := 1; i <= n; i++ {
		txn := core.TxnID(i)
		key := core.AccountID(1000 + i)
		tr := func(node core.NodeID, from, to core.StateCode) {
			add(core.Event{Kind: core.EvTransition, Node: node, Txn: txn, StateFrom: from, StateTo: to})
		}
		post := func(bank core.NodeID, msg core.MsgKind, from, to core.AccountID) {
			add(core.Event{Kind: core.EvPosting, Node: bank, Txn: txn, Msg: msg, Account: from, Account2: to, Amount: 100})
		}
		add(core.Event{Kind: core.EvSend, Node: core.NodeClient, Msg: core.MsgClientPay, MsgID: core.MsgID(i), Account: key, Account2: 1})
		tr(core.NodePSP, 0, core.PSPSubmitted.Code())
		tr(core.NodeSwitch, 0, core.SwitchInitiated.Code())
		post(bank1, core.MsgDebitReserve, payer, sys(bank1, core.AcctHolds))
		tr(core.NodeSwitch, core.SwitchInitiated.Code(), core.SwitchDebitReserved.Code())
		post(bank2, core.MsgCredit, sys(bank2, core.AcctReceivable), payee)
		tr(core.NodeSwitch, core.SwitchDebitReserved.Code(), core.SwitchCreditPosted.Code())
		post(bank1, core.MsgDebitCommit, sys(bank1, core.AcctHolds), sys(bank1, core.AcctPayable))
		tr(core.NodeSwitch, core.SwitchCreditPosted.Code(), core.SwitchCompleted.Code())
		tr(core.NodePSP, core.PSPSubmitted.Code(), core.PSPCompleted.Code())
		add(core.Event{Kind: core.EvSend, Node: core.NodePSP, Msg: core.MsgClientReply, MsgID: core.MsgID(i),
			Account: key, Txn: txn, StateTo: core.StateCode(core.StatusCompleted)})
	}
	return ev
}
