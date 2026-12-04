package bank_test

import (
	"bytes"
	"errors"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/bank"
	"github.com/shAsh-cy/switchyard/internal/core/coretest"
	"github.com/shAsh-cy/switchyard/internal/core/ledger"
)

var (
	node     = core.FirstBank
	payer    = core.NewAccountID(node, core.FirstCustomerAccount)
	payee    = core.NewAccountID(node, core.FirstCustomerAccount+1)
	poor     = core.NewAccountID(node, core.FirstCustomerAccount+2)
	foreign  = core.NewAccountID(core.BankNode(1), core.FirstCustomerAccount)
	holds    = core.NewAccountID(node, core.AcctHolds)
	payable  = core.NewAccountID(node, core.AcctPayable)
	receiv   = core.NewAccountID(node, core.AcctReceivable)
	funding  = core.NewAccountID(node, core.AcctFunding)
	opening  = core.Paise(10_000)
	txn      = core.TxnID(7)
	amount   = core.Paise(2_500)
	tooMuch  = core.Paise(20_000)
	nextID   core.MsgID
	genesisA = core.Genesis{Accounts: []core.AccountSpec{
		{ID: payer, Opening: opening},
		{ID: payee, Opening: opening},
		{ID: poor, Opening: 0},
		{ID: foreign, Opening: opening},
	}}
)

// fixture is one bank driven directly through Handle.
type fixture struct {
	t   *testing.T
	rig *coretest.Rig
	b   *bank.Bank
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	rig := coretest.NewRig(node, 2)
	rig.Env.Genesis = genesisA
	f := &fixture{t: t, rig: rig}
	f.restart()
	return f
}

func (f *fixture) restart() {
	f.t.Helper()
	b, err := bank.New(f.rig.Env)
	if err != nil {
		f.t.Fatal(err)
	}
	if err := b.Recover(); err != nil {
		f.t.Fatal(err)
	}
	f.b = b
}

// fresh returns a request ID that the inbox has never seen, so the state
// table rather than the inbox decides.
func fresh() core.MsgID {
	nextID++
	return core.MsgIDFor(core.TxnID(1<<40)+core.TxnID(nextID), core.StepNone)
}

func req(kind core.MsgKind, id core.MsgID) core.Message {
	m := core.Message{ID: id, Txn: txn, Kind: kind, From: core.NodeSwitch, To: node, Amount: amount, Payer: payer, Payee: payee}
	return m
}

func (f *fixture) send(m core.Message) {
	f.t.Helper()
	if err := f.b.Handle(&m); err != nil {
		f.t.Fatalf("Handle(%s): %v", m.Kind, err)
	}
}

func (f *fixture) state() (core.DebitState, core.CreditState) {
	var d core.DebitState
	var c core.CreditState
	f.b.Txns(func(id core.TxnID, ds core.DebitState, cs core.CreditState, _ core.Paise) {
		if id == txn {
			d, c = ds, cs
		}
	})
	return d, c
}

func (f *fixture) balance(a core.AccountID) core.Paise {
	var out core.Paise
	f.b.Balances(func(id core.AccountID, bal core.Paise) {
		if id == a {
			out = bal
		}
	})
	return out
}

// setup drives the transaction into a debit or credit state.
type setup []core.Message

func debitSetup(s core.DebitState) setup {
	switch s {
	case core.DebitNone:
		return nil
	case core.DebitReserved:
		return setup{req(core.MsgDebitReserve, 0)}
	case core.DebitDeclined:
		m := req(core.MsgDebitReserve, 0)
		m.Amount = tooMuch
		return setup{m}
	case core.DebitCommitted:
		return setup{req(core.MsgDebitReserve, 0), req(core.MsgDebitCommit, 0)}
	case core.DebitVoided:
		return setup{req(core.MsgDebitReserve, 0), req(core.MsgDebitVoid, 0)}
	case core.DebitTombstone:
		return setup{req(core.MsgDebitVoid, 0)}
	}
	return nil
}

func creditSetup(s core.CreditState) setup {
	switch s {
	case core.CreditNone:
		return nil
	case core.CreditApplied:
		return setup{req(core.MsgCredit, 0)}
	case core.CreditDeclined:
		m := req(core.MsgCredit, 0)
		m.Payee = foreign
		return setup{m}
	case core.CreditCancelled:
		return setup{req(core.MsgCreditCancel, 0)}
	}
	return nil
}

type cell struct {
	name    string
	setup   setup
	input   core.MsgKind
	ignore  bool
	result  core.Result
	reason  core.Reason
	debit   core.DebitState
	credit  core.CreditState
	from    core.AccountID // zero: no posting
	to      core.AccountID
	postAmt core.Paise
}

func debitCells() []cell {
	R, C, V := core.MsgDebitReserve, core.MsgDebitCommit, core.MsgDebitVoid
	n, res, dec := core.DebitNone, core.DebitReserved, core.DebitDeclined
	com, voi, tomb := core.DebitCommitted, core.DebitVoided, core.DebitTombstone
	s := debitSetup
	return []cell{
		{name: "none/reserve", setup: s(n), input: R, result: core.ResultReserved, debit: res, from: payer, to: holds, postAmt: amount},
		{name: "none/commit", setup: s(n), input: C, ignore: true, debit: n},
		{name: "none/void", setup: s(n), input: V, result: core.ResultVoided, debit: tomb},
		{name: "reserved/reserve", setup: s(res), input: R, result: core.ResultReserved, debit: res},
		{name: "reserved/commit", setup: s(res), input: C, result: core.ResultCommitted, debit: com, from: holds, to: payable, postAmt: amount},
		{name: "reserved/void", setup: s(res), input: V, result: core.ResultVoided, debit: voi, from: holds, to: payer, postAmt: amount},
		{name: "declined/reserve", setup: s(dec), input: R, result: core.ResultDeclined, reason: core.ReasonInsufficientFunds, debit: dec},
		{name: "declined/commit", setup: s(dec), input: C, ignore: true, debit: dec},
		{name: "declined/void", setup: s(dec), input: V, result: core.ResultVoided, debit: dec},
		{name: "committed/reserve", setup: s(com), input: R, result: core.ResultReserved, debit: com},
		{name: "committed/commit", setup: s(com), input: C, result: core.ResultCommitted, debit: com},
		{name: "committed/void", setup: s(com), input: V, ignore: true, debit: com},
		{name: "voided/reserve", setup: s(voi), input: R, result: core.ResultReserved, debit: voi},
		{name: "voided/commit", setup: s(voi), input: C, ignore: true, debit: voi},
		{name: "voided/void", setup: s(voi), input: V, result: core.ResultVoided, debit: voi},
		{name: "tombstone/reserve", setup: s(tomb), input: R, result: core.ResultDeclined, reason: core.ReasonTombstoned, debit: tomb},
		{name: "tombstone/commit", setup: s(tomb), input: C, ignore: true, debit: tomb},
		{name: "tombstone/void", setup: s(tomb), input: V, result: core.ResultVoided, debit: tomb},
	}
}

func creditCells() []cell {
	Cr, Ca := core.MsgCredit, core.MsgCreditCancel
	n, app := core.CreditNone, core.CreditApplied
	dec, can := core.CreditDeclined, core.CreditCancelled
	s := creditSetup
	return []cell{
		{name: "none/credit", setup: s(n), input: Cr, result: core.ResultCredited, credit: app, from: receiv, to: payee, postAmt: amount},
		{name: "none/cancel", setup: s(n), input: Ca, result: core.ResultCancelled, credit: can},
		{name: "applied/credit", setup: s(app), input: Cr, result: core.ResultCredited, credit: app},
		{name: "applied/cancel", setup: s(app), input: Ca, result: core.ResultAlreadyCredited, credit: app},
		{name: "declined/credit", setup: s(dec), input: Cr, result: core.ResultDeclined, reason: core.ReasonUnknownAccount, credit: dec},
		{name: "declined/cancel", setup: s(dec), input: Ca, result: core.ResultCancelled, credit: dec},
		{name: "cancelled/credit", setup: s(can), input: Cr, result: core.ResultDeclined, reason: core.ReasonTombstoned, credit: can},
		{name: "cancelled/cancel", setup: s(can), input: Ca, result: core.ResultCancelled, credit: can},
	}
}

func TestStateTables(t *testing.T) {
	for _, tc := range append(debitCells(), creditCells()...) {
		t.Run(tc.name, func(t *testing.T) {
			f := newFixture(t)
			for _, m := range tc.setup {
				m.ID = fresh()
				f.send(m)
			}
			f.rig.Reset()
			updates := f.rig.Store.Updates
			oldD, oldC := f.state()
			m := req(tc.input, fresh())
			f.send(m)
			checkCell(t, f, &tc, &m, updates, oldD, oldC)
			// Everything the cell decided must survive a restart.
			f.restart()
			if d, c := f.state(); d != tc.debit || c != tc.credit {
				t.Fatalf("after restart state = %s/%s", d, c)
			}
			if err := ledger.VerifyJournal(f.rig.Store); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func checkCell(t *testing.T, f *fixture, tc *cell, m *core.Message, updates int,
	oldD core.DebitState, oldC core.CreditState) {
	t.Helper()
	sent := f.rig.Net.Take()
	events := f.rig.Obs.Take()
	if d, c := f.state(); d != tc.debit || c != tc.credit {
		t.Fatalf("state = %s/%s, want %s/%s", d, c, tc.debit, tc.credit)
	}
	if tc.ignore {
		if len(sent) != 0 || f.rig.Store.Updates != updates {
			t.Fatalf("ignored cell sent %d messages or committed", len(sent))
		}
		if len(events) != 1 || events[0].Kind != core.EvIgnored || events[0].MsgID != m.ID {
			t.Fatalf("events = %+v, want one Ignored", events)
		}
		return
	}
	if f.rig.Store.Updates != updates+1 {
		t.Fatalf("step made %d commits, want 1", f.rig.Store.Updates-updates)
	}
	if len(sent) != 1 {
		t.Fatalf("sent %d messages", len(sent))
	}
	r := sent[0]
	if r.ID != m.ID || r.Txn != txn || r.To != core.NodeSwitch || r.From != node ||
		r.Result != tc.result || r.Reason != tc.reason {
		t.Fatalf("reply = %+v, want result %s reason %s", r, tc.result, tc.reason)
	}
	var postings, transitions int
	for _, e := range events {
		if e.Kind == core.EvPosting {
			postings++
			if e.Account != tc.from || e.Account2 != tc.to || e.Amount != tc.postAmt || e.Msg != tc.input || e.Txn != txn {
				t.Fatalf("posting = %+v", e)
			}
			continue
		}
		if e.Kind == core.EvTransition {
			transitions++
			wantFrom := core.StateCode(oldD)
			wantTo := tc.debit.Code()
			if oldC != tc.credit {
				wantFrom, wantTo = oldC.Code(), tc.credit.Code()
			}
			if e.StateFrom != wantFrom || e.StateTo != wantTo || e.Txn != txn {
				t.Fatalf("transition = %+v", e)
			}
			continue
		}
		t.Fatalf("unexpected event %+v", e)
	}
	wantPostings := 0
	if tc.postAmt != 0 {
		wantPostings = 1
	}
	wantTransitions := 0
	if oldD != tc.debit || oldC != tc.credit {
		wantTransitions = 1
	}
	if postings != wantPostings || transitions != wantTransitions {
		t.Fatalf("postings %d transitions %d, want %d %d", postings, transitions, wantPostings, wantTransitions)
	}
}

func TestInboxReplaysByteIdentical(t *testing.T) {
	for _, kinds := range [][]core.MsgKind{
		{core.MsgDebitReserve},
		{core.MsgDebitReserve, core.MsgDebitCommit},
		{core.MsgDebitReserve, core.MsgDebitVoid},
		{core.MsgDebitVoid},
		{core.MsgCredit},
		{core.MsgCreditCancel},
	} {
		t.Run(kinds[len(kinds)-1].String(), func(t *testing.T) {
			f := newFixture(t)
			var last core.Message
			for _, k := range kinds {
				last = req(k, core.MsgIDFor(txn, stepOf(k)))
				f.send(last)
			}
			first := f.rig.Net.Take()
			want := first[len(first)-1].AppendBinary(nil)
			balances := snapshot(f)
			f.rig.Reset()
			updates := f.rig.Store.Updates
			f.send(last)
			f.restart()
			f.send(last)
			sent := f.rig.Net.Take()
			if len(sent) != 2 {
				t.Fatalf("sent %d replies", len(sent))
			}
			for _, r := range sent {
				if got := r.AppendBinary(nil); !bytes.Equal(got, want) {
					t.Fatalf("replay differs:\n got %x\nwant %x", got, want)
				}
			}
			if f.rig.Store.Updates != updates || len(f.rig.Obs.Take()) != 0 {
				t.Fatal("duplicate committed or observed something")
			}
			if !equalBalances(balances, snapshot(f)) {
				t.Fatal("duplicate changed balances")
			}
		})
	}
}

var steps = map[core.MsgKind]core.Step{
	core.MsgDebitReserve: core.StepReserve, core.MsgDebitCommit: core.StepCommit,
	core.MsgDebitVoid: core.StepVoid, core.MsgCredit: core.StepCredit, core.MsgCreditCancel: core.StepCancel,
}

func stepOf(k core.MsgKind) core.Step { return steps[k] }

func snapshot(f *fixture) map[core.AccountID]core.Paise {
	out := map[core.AccountID]core.Paise{}
	f.b.Balances(func(a core.AccountID, bal core.Paise) { out[a] = bal })
	return out
}

func equalBalances(a, b map[core.AccountID]core.Paise) bool {
	if len(a) != len(b) {
		return false
	}
	for k, v := range a {
		if b[k] != v {
			return false
		}
	}
	return true
}

func TestDeclines(t *testing.T) {
	tests := []struct {
		name   string
		edit   func(m *core.Message)
		kind   core.MsgKind
		reason core.Reason
	}{
		{"reserve tenant mismatch", func(m *core.Message) { m.Tenant = 9 }, core.MsgDebitReserve, core.ReasonUnknownAccount},
		{"credit tenant mismatch", func(m *core.Message) { m.Tenant = 9 }, core.MsgCredit, core.ReasonUnknownAccount},
		{"reserve unknown payer", func(m *core.Message) { m.Payer = core.NewAccountID(node, 99) }, core.MsgDebitReserve, core.ReasonUnknownAccount},
		{"reserve other bank payer", func(m *core.Message) { m.Payer = foreign }, core.MsgDebitReserve, core.ReasonUnknownAccount},
		{"reserve from holds", func(m *core.Message) { m.Payer = holds }, core.MsgDebitReserve, core.ReasonUnknownAccount},
		{"credit to system account", func(m *core.Message) { m.Payee = payable }, core.MsgCredit, core.ReasonUnknownAccount},
		{"reserve insufficient", func(m *core.Message) { m.Payer = poor }, core.MsgDebitReserve, core.ReasonInsufficientFunds},
		{"reserve zero", func(m *core.Message) { m.Amount = 0 }, core.MsgDebitReserve, core.ReasonInvalid},
		{"credit too large", func(m *core.Message) { m.Amount = core.MaxPaymentAmount + 1 }, core.MsgCredit, core.ReasonInvalid},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			f := newFixture(t)
			before := snapshot(f)
			m := req(tc.kind, fresh())
			tc.edit(&m)
			f.send(m)
			sent := f.rig.Net.Take()
			if len(sent) != 1 || sent[0].Result != core.ResultDeclined || sent[0].Reason != tc.reason {
				t.Fatalf("reply = %+v", sent)
			}
			if !equalBalances(before, snapshot(f)) {
				t.Fatal("decline moved money")
			}
		})
	}
}

func TestTenantMatchAccepted(t *testing.T) {
	f := newFixture(t)
	acct := core.NewAccountID(node, 40)
	f.send(core.Message{ID: 1, Kind: core.MsgOpenAccount, From: core.NodeClient, To: node, Payer: acct, Amount: 500, Tenant: 5})
	m := req(core.MsgDebitReserve, fresh())
	m.Payer, m.Tenant, m.Amount = acct, 5, 400
	f.send(m)
	sent := f.rig.Net.Take()
	if len(sent) != 2 || sent[1].Result != core.ResultReserved {
		t.Fatalf("replies = %+v", sent)
	}
}

func TestOpenAccount(t *testing.T) {
	f := newFixture(t)
	f.rig.Reset()
	acct := core.NewAccountID(node, 40)
	open := core.Message{ID: 77, Kind: core.MsgOpenAccount, From: core.NodeClient, To: node, Payer: acct, Amount: 500, Tenant: 3}
	f.send(open)
	sent, events := f.rig.Net.Take(), f.rig.Obs.Take()
	if len(sent) != 1 || sent[0].Kind != core.MsgOpenReply || sent[0].Result != core.ResultOpened || sent[0].ID != 77 {
		t.Fatalf("reply = %+v", sent)
	}
	if len(events) != 1 || events[0].Kind != core.EvPosting || events[0].Msg != core.MsgOpenAccount ||
		events[0].Account != funding || events[0].Account2 != acct || events[0].Amount != 500 {
		t.Fatalf("events = %+v", events)
	}
	updates := f.rig.Store.Updates
	f.send(open)
	if sent := f.rig.Net.Take(); len(sent) != 1 || sent[0].Result != core.ResultOpened || f.rig.Store.Updates != updates {
		t.Fatalf("repeat: %+v", sent)
	}
	for name, change := range map[string]func(*core.Message){
		"other amount": func(m *core.Message) { m.Amount = 900 },
		"other tenant": func(m *core.Message) { m.Tenant = 4 },
	} {
		conflict := open
		change(&conflict)
		f.send(conflict)
		sent := f.rig.Net.Take()
		if len(sent) != 1 || sent[0].Result != core.ResultDeclined || sent[0].Reason != core.ReasonIdemMismatch ||
			f.rig.Store.Updates != updates {
			t.Fatalf("%s: %+v", name, sent)
		}
	}
	f.restart()
	f.send(open)
	if sent := f.rig.Net.Take(); len(sent) != 1 || sent[0].Result != core.ResultOpened {
		t.Fatalf("repeat after restart: %+v", sent)
	}
	if f.balance(acct) != 500 {
		t.Fatalf("balance after restart = %d", f.balance(acct))
	}
	for name, m := range map[string]core.Message{
		"system account": {ID: 1, Kind: core.MsgOpenAccount, From: core.NodeClient, Payer: holds, Amount: 1},
		"other bank":     {ID: 2, Kind: core.MsgOpenAccount, From: core.NodeClient, Payer: foreign, Amount: 1},
		"negative":       {ID: 3, Kind: core.MsgOpenAccount, From: core.NodeClient, Payer: core.NewAccountID(node, 41), Amount: -1},
	} {
		f.send(m)
		if sent := f.rig.Net.Take(); len(sent) != 1 || sent[0].Result != core.ResultDeclined || sent[0].Reason != core.ReasonInvalid {
			t.Fatalf("%s: %+v", name, sent)
		}
	}
	f.rig.Reset()
	bad := open
	bad.From = core.NodeSwitch
	f.send(bad)
	if len(f.rig.Net.Take()) != 0 || f.rig.Obs.Take()[0].Kind != core.EvIgnored {
		t.Fatal("OpenAccount from the switch must be ignored")
	}
}

func TestGenesis(t *testing.T) {
	rig := coretest.NewRig(node, 2)
	rig.Env.Genesis = genesisA
	b, err := bank.New(rig.Env)
	if err != nil {
		t.Fatal(err)
	}
	if err := b.Recover(); err != nil {
		t.Fatal(err)
	}
	events := rig.Obs.Take()
	if len(events) != 2 {
		t.Fatalf("genesis events = %d, want 2 (zero opening posts nothing, foreign skipped)", len(events))
	}
	for _, e := range events {
		if e.Kind != core.EvPosting || e.Msg != core.MsgNone || e.Account != funding || e.Amount != opening {
			t.Fatalf("event %+v", e)
		}
	}
	if rig.Store.Updates != 1 {
		t.Fatalf("genesis used %d commits", rig.Store.Updates)
	}
	var sum core.Paise
	var accounts int
	b.Balances(func(a core.AccountID, bal core.Paise) {
		sum += bal
		accounts++
		if a.Bank() != node {
			t.Fatalf("foreign account %d", uint64(a))
		}
	})
	if sum != 0 || accounts != 7 {
		t.Fatalf("trial balance %d over %d accounts", sum, accounts)
	}
	b2, _ := bank.New(rig.Env)
	if err := b2.Recover(); err != nil {
		t.Fatal(err)
	}
	if rig.Store.Updates != 1 || len(rig.Obs.Take()) != 0 {
		t.Fatal("second recovery re-posted genesis")
	}
}

func TestAuthFailureIgnored(t *testing.T) {
	f := newFixture(t)
	f.rig.Env.Auth = coretest.DenyAuth{}
	f.restart()
	f.rig.Reset()
	updates := f.rig.Store.Updates
	f.send(req(core.MsgDebitReserve, fresh()))
	events := f.rig.Obs.Take()
	if len(f.rig.Net.Take()) != 0 || f.rig.Store.Updates != updates || len(events) != 1 || events[0].Kind != core.EvIgnored {
		t.Fatalf("auth failure: events %+v", events)
	}
}

func TestIgnoresWrongSenderAndKinds(t *testing.T) {
	f := newFixture(t)
	f.rig.Reset()
	m := req(core.MsgDebitReserve, fresh())
	m.From = core.NodePSP
	f.send(m)
	f.send(req(core.MsgReserveReply, fresh()))
	f.send(req(core.MsgPay, fresh()))
	if err := f.b.Fire(core.Timer{Txn: txn, Kind: core.TimerRetry}); err != nil {
		t.Fatal(err)
	}
	if len(f.rig.Net.Take()) != 0 || len(f.rig.Obs.Take()) != 3 {
		t.Fatal("expected three Ignored events and no replies")
	}
}

func TestUpdateFailureSendsNothing(t *testing.T) {
	for _, mode := range []coretest.CrashMode{coretest.CrashBeforeApply, coretest.CrashAfterApply} {
		f := newFixture(t)
		f.rig.Reset()
		f.rig.Store.CrashNext(mode)
		m := req(core.MsgDebitReserve, core.MsgIDFor(txn, core.StepReserve))
		if err := f.b.Handle(&m); !errors.Is(err, core.ErrCrashed) {
			t.Fatalf("err = %v", err)
		}
		// Events are observed exactly when the batch is durable; messages
		// are never sent after a failed Update.
		wantEvents := 0
		if mode == coretest.CrashAfterApply {
			wantEvents = 2 // the reserve posting and the debit transition
		}
		if n, ev := len(f.rig.Net.Take()), len(f.rig.Obs.Take()); n != 0 || ev != wantEvents {
			t.Fatalf("failed commit sent %d messages and %d events, want 0 and %d", n, ev, wantEvents)
		}
		f.restart()
		f.send(m)
		sent := f.rig.Net.Take()
		if len(sent) != 1 || sent[0].Result != core.ResultReserved {
			t.Fatalf("after restart: %+v", sent)
		}
		if got := f.balance(holds); got != amount {
			t.Fatalf("holds = %d after crash mode %d", got, mode)
		}
	}
}

func TestIntraBankBothSides(t *testing.T) {
	f := newFixture(t)
	for _, k := range []core.MsgKind{core.MsgDebitReserve, core.MsgCredit, core.MsgDebitCommit} {
		f.send(req(k, core.MsgIDFor(txn, stepOf(k))))
	}
	if d, c := f.state(); d != core.DebitCommitted || c != core.CreditApplied {
		t.Fatalf("state %s/%s", d, c)
	}
	if f.balance(payer) != opening-amount || f.balance(payee) != opening+amount ||
		f.balance(payable) != amount || f.balance(receiv) != -amount || f.balance(holds) != 0 {
		t.Fatal("balances")
	}
	f.restart()
	if d, c := f.state(); d != core.DebitCommitted || c != core.CreditApplied {
		t.Fatalf("after restart %s/%s", d, c)
	}
}

func TestNewRejectsNonBank(t *testing.T) {
	if _, err := bank.New(core.Env{Node: core.NodeSwitch}); !errors.Is(err, bank.ErrNotBank) {
		t.Fatalf("err = %v", err)
	}
}

func TestReplayDoesNotAllocate(t *testing.T) {
	f := newFixture(t)
	m := req(core.MsgDebitReserve, core.MsgIDFor(txn, core.StepReserve))
	f.send(m)
	f.rig.Env.Net = discard{}
	f.rig.Env.Observer = discard{}
	f.restart()
	allocs := testing.AllocsPerRun(100, func() { _ = f.b.Handle(&m) })
	if allocs != 0 {
		t.Fatalf("replay allocates %.1f times", allocs)
	}
}

type discard struct{}

func (discard) Send(*core.Message)  {}
func (discard) Observe(*core.Event) {}
