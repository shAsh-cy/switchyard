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

// applyDeltaSQL updates a balance and appends the entry that records it in
// one statement: the entry's sequence number and balance come from the
// updated balance row.
const applyDeltaSQL = `WITH b AS (
	INSERT INTO api_balances (account_id, available, held, last_seq)
	VALUES ($1, $2, $3, 1)
	ON CONFLICT (account_id) DO UPDATE SET
		available = api_balances.available + EXCLUDED.available,
		held = api_balances.held + EXCLUDED.held,
		last_seq = api_balances.last_seq + 1
	RETURNING available, last_seq
)
INSERT INTO api_entries (account_id, seq, txn_id, step, amount, balance_after, at)
SELECT $1, b.last_seq, $4, $5, $2, b.available, $6 FROM b`

const appendTransitionSQL = `INSERT INTO api_transitions (txn_id, state, at, cause) VALUES ($1, $2, $3, $4)`

const setOutcomeSQL = `INSERT INTO api_outcomes (txn_id, status) VALUES ($1, $2)
	ON CONFLICT (txn_id) DO UPDATE SET status = EXCLUDED.status`

// Apply implements api.ReadModel. It sends every change as one pipelined
// batch, which PostgreSQL runs as one implicit transaction: one round trip
// and one commit for the whole batch.
func (r *Repo) Apply(ctx context.Context, changes []api.Change) error {
	if len(changes) == 0 {
		return nil
	}
	b := &pgx.Batch{}
	for i := range changes {
		if err := queueChange(b, &changes[i]); err != nil {
			return err
		}
	}
	if err := r.pool.SendBatch(ctx, b).Close(); err != nil {
		return fmt.Errorf("pgrepo: apply %d changes: %w", len(changes), err)
	}
	return nil
}

func queueChange(b *pgx.Batch, c *api.Change) error {
	switch c.Kind {
	case api.ChangeDelta:
		d := &c.Delta
		b.Queue(applyDeltaSQL, int64(c.Account), int64(d.Available), int64(d.Held), int64(d.Txn), string(d.Step), d.At)
	case api.ChangeTransition:
		t := &c.Transition
		b.Queue(appendTransitionSQL, int64(c.Txn), int16(t.State), t.At, t.Cause)
	case api.ChangeOutcome:
		b.Queue(setOutcomeSQL, int64(c.Txn), int16(c.Status))
	default:
		return fmt.Errorf("pgrepo: unknown change kind %d", c.Kind)
	}
	return nil
}

// ApplyDelta applies one delta, as Apply would.
func (r *Repo) ApplyDelta(ctx context.Context, acct core.AccountID, d api.Delta) error {
	return r.Apply(ctx, []api.Change{api.DeltaChange(acct, d)})
}

// AppendTransition appends one transition, as Apply would.
func (r *Repo) AppendTransition(ctx context.Context, txn core.TxnID, t runtime.Transition) error {
	return r.Apply(ctx, []api.Change{api.TransitionChange(txn, t)})
}

// SetOutcome sets one outcome, as Apply would.
func (r *Repo) SetOutcome(ctx context.Context, txn core.TxnID, st core.PaymentStatus) error {
	return r.Apply(ctx, []api.Change{api.OutcomeChange(txn, st)})
}

// PayerOf implements api.ReadModel.
func (r *Repo) PayerOf(ctx context.Context, txn core.TxnID) (core.AccountID, error) {
	var payer int64
	if err := r.pool.QueryRow(ctx, `SELECT payer FROM api_payments WHERE id = $1`, int64(txn)).Scan(&payer); err != nil {
		return 0, fmt.Errorf("pgrepo: payer: %w", mapErr(err))
	}
	return core.AccountID(payer), nil
}
