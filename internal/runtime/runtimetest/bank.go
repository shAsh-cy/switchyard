package runtimetest

import "github.com/shAsh-cy/switchyard/internal/core"

// FakeBank opens accounts, reserves, commits, voids, and credits, emitting
// a posting event for each. It checks funds, account existence, and
// tenants, and replays its reply to a repeated request.
type FakeBank struct {
	env    core.Env
	accts  map[core.AccountID]*fakeAcct
	debits map[core.TxnID]*fakeDebit
}

type fakeAcct struct {
	balance core.Paise
	tenant  core.TenantID
}

type fakeDebit struct {
	payer  core.AccountID
	amount core.Paise
	state  core.DebitState
}

// Recover implements core.Actor.
func (b *FakeBank) Recover() error { return nil }

// Fire implements core.Actor.
func (b *FakeBank) Fire(core.Timer) error { return nil }

// Handle implements core.Actor.
func (b *FakeBank) Handle(m *core.Message) error {
	var res core.Result
	var why core.Reason
	// A fake handles only the requests it needs.
	//exhaustive:ignore
	switch m.Kind {
	case core.MsgOpenAccount:
		res = b.open(m)
	case core.MsgDebitReserve:
		res, why = b.reserve(m)
	case core.MsgDebitCommit:
		res = b.settle(m, core.DebitCommitted, core.ResultCommitted)
	case core.MsgDebitVoid:
		res = b.settle(m, core.DebitVoided, core.ResultVoided)
	case core.MsgCredit:
		res, why = b.credit(m)
	default:
		return nil
	}
	if err := persist(&b.env, core.SpaceInbox, uint64(m.ID), uint64(res)); err != nil {
		return err
	}
	b.env.Net.Send(&core.Message{ID: m.ID, Txn: m.Txn, Kind: m.Kind + 1, From: b.env.Node, To: m.From,
		Amount: m.Amount, Result: res, Reason: why})
	return nil
}

func (b *FakeBank) acct(n uint64) core.AccountID { return core.NewAccountID(b.env.Node, n) }

func (b *FakeBank) post(m *core.Message, from, to core.AccountID, amt core.Paise) {
	if a := b.accts[from]; a != nil {
		a.balance -= amt
	}
	if a := b.accts[to]; a != nil {
		a.balance += amt
	}
	b.env.Observer.Observe(&core.Event{Kind: core.EvPosting, Node: b.env.Node, Txn: m.Txn, Msg: m.Kind,
		Amount: amt, Account: from, Account2: to})
}

func (b *FakeBank) open(m *core.Message) core.Result {
	if _, ok := b.accts[m.Payer]; !ok {
		b.accts[m.Payer] = &fakeAcct{tenant: m.Tenant}
		b.post(m, b.acct(core.AcctFunding), m.Payer, m.Amount)
	}
	return core.ResultOpened
}

func (b *FakeBank) reserve(m *core.Message) (core.Result, core.Reason) {
	if d, ok := b.debits[m.Txn]; ok {
		if d.state == core.DebitDeclined {
			return core.ResultDeclined, core.ReasonNone
		}
		return core.ResultReserved, core.ReasonNone
	}
	a := b.accts[m.Payer]
	switch {
	case a == nil || a.tenant != m.Tenant:
		b.debits[m.Txn] = &fakeDebit{state: core.DebitDeclined}
		return core.ResultDeclined, core.ReasonUnknownAccount
	case a.balance < m.Amount:
		b.debits[m.Txn] = &fakeDebit{state: core.DebitDeclined}
		return core.ResultDeclined, core.ReasonInsufficientFunds
	}
	b.debits[m.Txn] = &fakeDebit{payer: m.Payer, amount: m.Amount, state: core.DebitReserved}
	b.post(m, m.Payer, b.acct(core.AcctHolds), m.Amount)
	return core.ResultReserved, core.ReasonNone
}

func (b *FakeBank) settle(m *core.Message, next core.DebitState, res core.Result) core.Result {
	d, ok := b.debits[m.Txn]
	if !ok || d.state != core.DebitReserved {
		return res
	}
	d.state = next
	if next == core.DebitCommitted {
		b.post(m, b.acct(core.AcctHolds), b.acct(core.AcctPayable), d.amount)
	} else {
		b.post(m, b.acct(core.AcctHolds), d.payer, d.amount)
	}
	return res
}

func (b *FakeBank) credit(m *core.Message) (core.Result, core.Reason) {
	a := b.accts[m.Payee]
	if a == nil || a.tenant != m.Tenant {
		return core.ResultDeclined, core.ReasonUnknownAccount
	}
	b.post(m, b.acct(core.AcctReceivable), m.Payee, m.Amount)
	return core.ResultCredited, core.ReasonNone
}
