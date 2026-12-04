package bank

import (
	"errors"
	"fmt"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/ledger"
	"github.com/shAsh-cy/switchyard/internal/core/mutation"
)

// The functions in this file are the columns of the debit-side and
// credit-side state tables in docs/PROTOCOL.md §5. Each updates rec in place
// and returns the reply to record, or ignored.

func (b *Bank) acct(number uint64) core.AccountID { return core.NewAccountID(b.env.Node, number) }

// reserve is the DebitReserve column.
func (b *Bank) reserve(m *core.Message, rec *txnRec) outcome {
	switch rec.debit {
	case core.DebitNone:
		return b.newReserve(m, rec)
	case core.DebitReserved, core.DebitCommitted, core.DebitVoided:
		return answer(core.ResultReserved, core.ReasonNone, rec.debitAmount)
	case core.DebitDeclined:
		return answer(core.ResultDeclined, rec.debitReason, rec.debitAmount)
	case core.DebitTombstone:
		return answer(core.ResultDeclined, core.ReasonTombstoned, m.Amount)
	}
	return ignored
}

func (b *Bank) newReserve(m *core.Message, rec *txnRec) outcome {
	rec.debitAmount = m.Amount
	rec.payer = m.Payer
	p := ledger.Posting{Txn: m.Txn, From: m.Payer, To: b.acct(core.AcctHolds), Amount: m.Amount, Kind: m.Kind}
	why := b.refusal(m.Payer, m.Tenant, m.Amount)
	if why == core.ReasonNone {
		why = postingRefusal(b.ledger.Check(p))
	}
	if why != core.ReasonNone {
		rec.debit = core.DebitDeclined
		rec.debitReason = why
		return answer(core.ResultDeclined, why, m.Amount)
	}
	rec.debit = core.DebitReserved
	return outcome{posting: p, result: core.ResultReserved, amount: m.Amount}
}

// commit is the DebitCommit column.
func (b *Bank) commit(m *core.Message, rec *txnRec) outcome {
	switch rec.debit {
	case core.DebitReserved:
		rec.debit = core.DebitCommitted
		return outcome{
			posting: ledger.Posting{
				Txn: m.Txn, From: b.acct(core.AcctHolds), To: b.acct(core.AcctPayable),
				Amount: rec.debitAmount, Kind: m.Kind,
			},
			result: core.ResultCommitted,
		}
	case core.DebitCommitted:
		return answer(core.ResultCommitted, core.ReasonNone, 0)
	case core.DebitNone, core.DebitDeclined, core.DebitVoided, core.DebitTombstone:
	}
	return ignored
}

// void is the DebitVoid column.
func (b *Bank) void(m *core.Message, rec *txnRec) outcome {
	switch rec.debit {
	case core.DebitNone:
		// A void for an unseen transaction leaves a tombstone so that a late
		// DebitReserve is refused. Mutation M03 skips the tombstone here.
		if !b.env.Mut.Has(mutation.M03) {
			rec.debit = core.DebitTombstone
		}
		return answer(core.ResultVoided, core.ReasonNone, 0)
	case core.DebitReserved:
		rec.debit = core.DebitVoided
		return outcome{
			posting: ledger.Posting{
				Txn: m.Txn, From: b.acct(core.AcctHolds), To: rec.payer,
				Amount: rec.debitAmount, Kind: m.Kind,
			},
			result: core.ResultVoided,
		}
	case core.DebitDeclined, core.DebitVoided, core.DebitTombstone:
		return answer(core.ResultVoided, core.ReasonNone, 0)
	case core.DebitCommitted:
	}
	return ignored
}

// credit is the Credit column.
func (b *Bank) credit(m *core.Message, rec *txnRec) outcome {
	switch rec.credit {
	case core.CreditNone:
		return b.newCredit(m, rec)
	case core.CreditApplied:
		return answer(core.ResultCredited, core.ReasonNone, rec.creditAmount)
	case core.CreditDeclined:
		return answer(core.ResultDeclined, rec.creditReason, rec.creditAmount)
	case core.CreditCancelled:
		return answer(core.ResultDeclined, core.ReasonTombstoned, m.Amount)
	}
	return ignored
}

func (b *Bank) newCredit(m *core.Message, rec *txnRec) outcome {
	rec.creditAmount = m.Amount
	rec.payee = m.Payee
	p := ledger.Posting{Txn: m.Txn, From: b.acct(core.AcctReceivable), To: m.Payee, Amount: m.Amount, Kind: m.Kind}
	why := b.refusal(m.Payee, m.Tenant, m.Amount)
	if why == core.ReasonNone {
		why = postingRefusal(b.ledger.Check(p))
	}
	if why != core.ReasonNone {
		rec.credit = core.CreditDeclined
		rec.creditReason = why
		return answer(core.ResultDeclined, why, m.Amount)
	}
	rec.credit = core.CreditApplied
	return outcome{posting: p, result: core.ResultCredited, amount: m.Amount}
}

// cancel is the CreditCancel column.
func (b *Bank) cancel(_ *core.Message, rec *txnRec) outcome {
	switch rec.credit {
	case core.CreditNone:
		// A cancel for an unseen transaction leaves a tombstone so that a late
		// Credit is refused. Mutation M05 skips the tombstone here.
		if !b.env.Mut.Has(mutation.M05) {
			rec.credit = core.CreditCancelled
		}
		return answer(core.ResultCancelled, core.ReasonNone, 0)
	case core.CreditApplied:
		return answer(core.ResultAlreadyCredited, core.ReasonNone, 0)
	case core.CreditDeclined, core.CreditCancelled:
		return answer(core.ResultCancelled, core.ReasonNone, 0)
	}
	return ignored
}

// refusal checks the amount and that a is one of this bank's customer
// accounts opened for tenant (docs/PROTOCOL.md §5 Tenants).
func (b *Bank) refusal(a core.AccountID, tenant core.TenantID, amount core.Paise) core.Reason {
	if amount < 1 || amount > core.MaxPaymentAmount {
		return core.ReasonInvalid
	}
	if a.Bank() != b.env.Node || a.Kind() != core.KindCustomer {
		return core.ReasonUnknownAccount
	}
	owner, ok := b.ledger.Tenant(a)
	if !ok {
		return core.ReasonUnknownAccount
	}
	// Mutation M14 skips the tenant comparison here.
	if !b.env.Mut.Has(mutation.M14) {
		if owner != tenant {
			return core.ReasonUnknownAccount
		}
	}
	return core.ReasonNone
}

// postingRefusal maps a refused posting to the reason reported to the switch.
func postingRefusal(err error) core.Reason {
	switch {
	case err == nil:
		return core.ReasonNone
	case errors.Is(err, core.ErrInsufficientFunds):
		return core.ReasonInsufficientFunds
	case errors.Is(err, core.ErrUnknownAccount):
		return core.ReasonUnknownAccount
	}
	return core.ReasonInvalid
}

// open handles OpenAccount from the client. It needs no inbox record: the
// account records its tenant and opening balance, so an identical repeat is
// answered OPENED without posting and a conflicting one (another tenant or
// opening balance) DECLINED with IDEM_MISMATCH, and the reply is a function
// of the request and the account alone. Mutation M15 answers every repeat
// OPENED here.
func (b *Bank) open(m *core.Message) error {
	if m.From != core.NodeClient {
		b.ignore(m)
		return nil
	}
	a := m.Payer
	funding, _ := b.ledger.Balance(b.acct(core.AcctFunding))
	_, overflow := funding.Sub(m.Amount)
	switch {
	case a.Bank() != b.env.Node || a.Kind() != core.KindCustomer || m.Amount < 0 || overflow != nil:
		b.sendOpenReply(m, core.ResultDeclined, core.ReasonInvalid)
		return nil
	case b.ledger.Exists(a):
		if b.env.Mut.Has(mutation.M15) {
			// The account exists, so the request has been served.
			b.sendOpenReply(m, core.ResultOpened, core.ReasonNone)
			return nil
		}
		if b.sameOpening(a, m) {
			b.sendOpenReply(m, core.ResultOpened, core.ReasonNone)
		} else {
			b.sendOpenReply(m, core.ResultDeclined, core.ReasonIdemMismatch)
		}
		return nil
	}
	b.batch.Reset()
	if err := b.ledger.Open(a, m.Tenant, m.Amount, &b.batch); err != nil {
		return fmt.Errorf("bank %s: open: %w", b.env.Node, err)
	}
	p := ledger.Posting{From: b.acct(core.AcctFunding), To: a, Amount: m.Amount, Kind: core.MsgOpenAccount}
	if p.Amount > 0 {
		if err := b.ledger.Post(p, &b.batch); err != nil {
			return fmt.Errorf("bank %s: open: %w", b.env.Node, err)
		}
		b.stagePosting(&p)
	}
	if err := b.env.Store.Update(&b.batch); err != nil {
		return fmt.Errorf("bank %s: open commit: %w", b.env.Node, err)
	}
	b.sendOpenReply(m, core.ResultOpened, core.ReasonNone)
	return nil
}

// sameOpening reports whether OpenAccount m repeats the opening of existing
// account a: the same tenant and, when the account records it, the same
// opening balance.
func (b *Bank) sameOpening(a core.AccountID, m *core.Message) bool {
	tenant, _ := b.ledger.Tenant(a)
	if tenant != m.Tenant {
		return false
	}
	opening, known := b.ledger.Opening(a)
	return !known || opening == m.Amount
}

func (b *Bank) sendOpenReply(m *core.Message, r core.Result, why core.Reason) {
	b.reply = core.Message{
		ID:     m.ID,
		Kind:   core.MsgOpenReply,
		From:   b.env.Node,
		To:     m.From,
		Tenant: m.Tenant,
		Payer:  m.Payer,
		Amount: m.Amount,
		Result: r,
		Reason: why,
	}
	b.env.Auth.Seal(&b.reply)
	b.env.Net.Send(&b.reply)
}
