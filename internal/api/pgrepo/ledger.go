package pgrepo

import (
	"context"
	"errors"
	"fmt"
	"math"

	"github.com/jackc/pgx/v5"

	"github.com/shAsh-cy/switchyard/internal/api"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/runtime"
)

// Balance implements api.AccountRepo.
func (r *Repo) Balance(ctx context.Context, id core.AccountID) (api.Balance, error) {
	var avail, held int64
	err := r.pool.QueryRow(ctx, `SELECT available, held FROM api_balances WHERE account_id = $1`, int64(id)).
		Scan(&avail, &held)
	if errors.Is(err, pgx.ErrNoRows) {
		return api.Balance{}, nil
	}
	if err != nil {
		return api.Balance{}, fmt.Errorf("pgrepo: balance: %w", err)
	}
	return api.Balance{Available: core.Paise(avail), Held: core.Paise(held)}, nil
}

// Entries implements api.AccountRepo.
func (r *Repo) Entries(ctx context.Context, id core.AccountID, before uint64, limit int) ([]api.Entry, error) {
	if before == 0 {
		before = math.MaxInt64
	}
	rows, err := r.pool.Query(ctx, `SELECT seq, txn_id, step, amount, balance_after, at FROM api_entries
		WHERE account_id = $1 AND seq < $2 ORDER BY seq DESC LIMIT $3`, int64(id), int64(before), limit)
	if err != nil {
		return nil, fmt.Errorf("pgrepo: entries: %w", err)
	}
	out, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (api.Entry, error) {
		var e api.Entry
		var seq, txn, amount, after int64
		var step string
		err := row.Scan(&seq, &txn, &step, &amount, &after, &e.At)
		e.Seq, e.Txn, e.Step, e.Amount, e.BalanceAfter = uint64(seq), core.TxnID(txn), api.Step(step), core.Paise(amount), core.Paise(after)
		return e, err
	})
	if err != nil {
		return nil, fmt.Errorf("pgrepo: entries: %w", err)
	}
	return out, nil
}

// ApplyDelta implements api.ReadModel: it updates the balance and appends
// the entry in one transaction.
func (r *Repo) ApplyDelta(ctx context.Context, acct core.AccountID, d api.Delta) error {
	err := pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
		var avail, seq int64
		err := tx.QueryRow(ctx, `INSERT INTO api_balances (account_id, available, held, last_seq)
			VALUES ($1, $2, $3, 1)
			ON CONFLICT (account_id) DO UPDATE SET
				available = api_balances.available + EXCLUDED.available,
				held = api_balances.held + EXCLUDED.held,
				last_seq = api_balances.last_seq + 1
			RETURNING available, last_seq`, int64(acct), int64(d.Available), int64(d.Held)).Scan(&avail, &seq)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `INSERT INTO api_entries (account_id, seq, txn_id, step, amount, balance_after, at)
			VALUES ($1, $2, $3, $4, $5, $6, $7)`,
			int64(acct), seq, int64(d.Txn), string(d.Step), int64(d.Available), avail, d.At)
		return err
	})
	if err != nil {
		return fmt.Errorf("pgrepo: apply delta: %w", err)
	}
	return nil
}

// AppendTransition implements api.ReadModel.
func (r *Repo) AppendTransition(ctx context.Context, txn core.TxnID, t runtime.Transition) error {
	_, err := r.pool.Exec(ctx, `INSERT INTO api_transitions (txn_id, state, at, cause) VALUES ($1, $2, $3, $4)`,
		int64(txn), int16(t.State), t.At, t.Cause)
	if err != nil {
		return fmt.Errorf("pgrepo: append transition: %w", err)
	}
	return nil
}

// SetOutcome implements api.ReadModel.
func (r *Repo) SetOutcome(ctx context.Context, txn core.TxnID, st core.PaymentStatus) error {
	_, err := r.pool.Exec(ctx, `INSERT INTO api_outcomes (txn_id, status) VALUES ($1, $2)
		ON CONFLICT (txn_id) DO UPDATE SET status = EXCLUDED.status`, int64(txn), int16(st))
	if err != nil {
		return fmt.Errorf("pgrepo: set outcome: %w", err)
	}
	return nil
}

// PayerOf implements api.ReadModel.
func (r *Repo) PayerOf(ctx context.Context, txn core.TxnID) (core.AccountID, error) {
	var payer int64
	if err := r.pool.QueryRow(ctx, `SELECT payer FROM api_payments WHERE id = $1`, int64(txn)).Scan(&payer); err != nil {
		return 0, fmt.Errorf("pgrepo: payer: %w", mapErr(err))
	}
	return core.AccountID(payer), nil
}
