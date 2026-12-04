package pgrepo

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/shAsh-cy/switchyard/internal/api"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/runtime"
)

// CreatePayment implements api.PaymentRepo.
func (r *Repo) CreatePayment(ctx context.Context, p api.Payment) error {
	_, err := r.pool.Exec(ctx, `INSERT INTO api_payments (id, sandbox_id, payer, payee, amount, scenario, created_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (id) DO NOTHING`,
		int64(p.ID), int64(p.Sandbox), int64(p.Payer), int64(p.Payee), int64(p.Amount), int16(p.Scenario), p.CreatedAt)
	if err != nil {
		return fmt.Errorf("pgrepo: create payment: %w", mapErr(err))
	}
	return nil
}

// Payment implements api.PaymentRepo.
func (r *Repo) Payment(ctx context.Context, id core.TxnID) (api.Payment, error) {
	p := api.Payment{ID: id, Status: core.StatusPending}
	var sandbox, payer, payee, amount int64
	var scenario int16
	var status *int16
	err := r.pool.QueryRow(ctx, `SELECT p.sandbox_id, p.payer, p.payee, p.amount, p.scenario, p.created_at, o.status
		FROM api_payments p LEFT JOIN api_outcomes o ON o.txn_id = p.id WHERE p.id = $1`, int64(id)).
		Scan(&sandbox, &payer, &payee, &amount, &scenario, &p.CreatedAt, &status)
	if err != nil {
		return p, fmt.Errorf("pgrepo: payment: %w", mapErr(err))
	}
	p.Sandbox, p.Payer, p.Payee, p.Amount = core.TenantID(sandbox), core.AccountID(payer), core.AccountID(payee), core.Paise(amount)
	p.Scenario = runtime.Scenario(scenario)
	if status != nil {
		p.Status = core.PaymentStatus(*status)
	}
	p.Transitions, err = r.transitions(ctx, id)
	return p, err
}

func (r *Repo) transitions(ctx context.Context, id core.TxnID) ([]runtime.Transition, error) {
	rows, err := r.pool.Query(ctx, `SELECT state, at, cause FROM api_transitions WHERE txn_id = $1 ORDER BY id`, int64(id))
	if err != nil {
		return nil, fmt.Errorf("pgrepo: transitions: %w", err)
	}
	out, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (runtime.Transition, error) {
		var t runtime.Transition
		var state int16
		err := row.Scan(&state, &t.At, &t.Cause)
		t.State = core.SwitchState(state)
		return t, err
	})
	if err != nil {
		return nil, fmt.Errorf("pgrepo: transitions: %w", err)
	}
	return out, nil
}

// PendingScenarios implements api.PaymentRepo.
func (r *Repo) PendingScenarios(ctx context.Context, limit int) (map[core.TxnID]runtime.Scenario, error) {
	rows, err := r.pool.Query(ctx, `SELECT p.id, p.scenario FROM api_payments p
		WHERE p.scenario <> $1 AND NOT EXISTS (SELECT 1 FROM api_outcomes o WHERE o.txn_id = p.id)
		ORDER BY p.created_at, p.id LIMIT $2`, int16(runtime.ScenarioNone), limit)
	if err != nil {
		return nil, fmt.Errorf("pgrepo: pending scenarios: %w", err)
	}
	out := map[core.TxnID]runtime.Scenario{}
	var id int64
	var scenario int16
	_, err = pgx.ForEachRow(rows, []any{&id, &scenario}, func() error {
		out[core.TxnID(id)] = runtime.Scenario(scenario)
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("pgrepo: pending scenarios: %w", err)
	}
	return out, nil
}

// CountPayments implements api.PaymentRepo.
func (r *Repo) CountPayments(ctx context.Context, sandbox core.TenantID) (int, error) {
	var n int
	if err := r.pool.QueryRow(ctx, `SELECT count(*) FROM api_payments WHERE sandbox_id = $1`, int64(sandbox)).Scan(&n); err != nil {
		return 0, fmt.Errorf("pgrepo: count payments: %w", err)
	}
	return n, nil
}

// Begin implements api.IdempotencyRepo. A new key, the common case, costs
// one statement in its own implicit transaction; only a key that exists
// needs the transaction that locks and inspects its row.
func (r *Repo) Begin(ctx context.Context, rec api.IdemRecord, now time.Time) (api.IdemRecord, api.BeginOutcome, error) {
	tag, err := r.pool.Exec(ctx, `INSERT INTO api_idempotency (key_id, key, hash, fingerprint, locked_until)
		VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
		rec.KeyID, rec.Key, int64(rec.Hash), rec.Fingerprint[:], rec.LockedUntil)
	if err != nil {
		return api.IdemRecord{}, 0, fmt.Errorf("pgrepo: begin idempotency: %w", err)
	}
	if tag.RowsAffected() == 1 {
		return rec, api.BeginAcquired, nil
	}
	var out api.IdemRecord
	var outcome api.BeginOutcome
	err = pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
		out, outcome, err = existing(ctx, tx, rec, now)
		return err
	})
	if err != nil {
		return api.IdemRecord{}, 0, fmt.Errorf("pgrepo: begin idempotency: %w", err)
	}
	return out, outcome, nil
}

// existing decides about a record that already exists, under a row lock.
// No row means the insert lost to another key with the same hash.
func existing(ctx context.Context, tx pgx.Tx, rec api.IdemRecord, now time.Time) (api.IdemRecord, api.BeginOutcome, error) {
	old := api.IdemRecord{KeyID: rec.KeyID, Key: rec.Key}
	var hash int64
	var fp, body []byte
	var status *int32
	err := tx.QueryRow(ctx, `SELECT hash, fingerprint, locked_until, response_status, response_body
		FROM api_idempotency WHERE key_id = $1 AND key = $2 FOR UPDATE`, rec.KeyID, rec.Key).
		Scan(&hash, &fp, &old.LockedUntil, &status, &body)
	if errors.Is(err, pgx.ErrNoRows) {
		return api.IdemRecord{}, api.BeginCollision, nil
	}
	if err != nil {
		return old, 0, err
	}
	old.Hash = core.IdemKey(hash)
	copy(old.Fingerprint[:], fp)
	if status != nil {
		old.Response = &api.StoredResponse{Status: int(*status), Body: body}
	}
	switch {
	case old.Fingerprint != rec.Fingerprint:
		return old, api.BeginMismatch, nil
	case old.Response != nil:
		return old, api.BeginReplay, nil
	case now.Before(old.LockedUntil):
		return old, api.BeginInFlight, nil
	}
	_, err = tx.Exec(ctx, `UPDATE api_idempotency SET locked_until = $3 WHERE key_id = $1 AND key = $2`,
		rec.KeyID, rec.Key, rec.LockedUntil)
	old.LockedUntil = rec.LockedUntil
	return old, api.BeginAcquired, err
}

// Complete implements api.IdempotencyRepo.
func (r *Repo) Complete(ctx context.Context, keyID, key string, resp api.StoredResponse) error {
	tag, err := r.pool.Exec(ctx, `UPDATE api_idempotency SET response_status = $3, response_body = $4
		WHERE key_id = $1 AND key = $2`, keyID, key, int32(resp.Status), resp.Body)
	if err != nil {
		return fmt.Errorf("pgrepo: complete idempotency: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return api.ErrNotFound
	}
	return nil
}

// Release implements api.IdempotencyRepo.
func (r *Repo) Release(ctx context.Context, keyID, key string) error {
	_, err := r.pool.Exec(ctx, `DELETE FROM api_idempotency WHERE key_id = $1 AND key = $2`, keyID, key)
	if err != nil {
		return fmt.Errorf("pgrepo: release idempotency: %w", err)
	}
	return nil
}
