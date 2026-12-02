package pgrepo

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/shAsh-cy/switchyard/internal/api"
	"github.com/shAsh-cy/switchyard/internal/core"
)

// CreateSandbox implements api.SandboxRepo in one transaction.
func (r *Repo) CreateSandbox(ctx context.Context, s api.Sandbox, k api.KeyRecord, accts []api.Account) error {
	err := pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
		b := &pgx.Batch{}
		b.Queue(`INSERT INTO api_sandboxes (id, created_at, expires_at, origin) VALUES ($1, $2, $3, $4)`,
			int64(s.ID), s.CreatedAt, s.ExpiresAt, s.Origin)
		b.Queue(`INSERT INTO api_keys (id, sandbox_id, mac) VALUES ($1, $2, $3)`, k.ID, int64(k.Sandbox), k.MAC[:])
		for _, a := range accts {
			b.Queue(`INSERT INTO api_accounts (id, sandbox_id, label, opening) VALUES ($1, $2, $3, $4)`,
				int64(a.ID), int64(a.Sandbox), a.Label, int64(a.Opening))
		}
		return tx.SendBatch(ctx, b).Close()
	})
	if err != nil {
		return fmt.Errorf("pgrepo: create sandbox: %w", mapErr(err))
	}
	return nil
}

// CountActiveSandboxes implements api.SandboxRepo.
func (r *Repo) CountActiveSandboxes(ctx context.Context, origin string, now time.Time) (int, error) {
	var n int
	err := r.pool.QueryRow(ctx, `SELECT count(*) FROM api_sandboxes WHERE origin = $1 AND expires_at > $2`,
		origin, now).Scan(&n)
	if err != nil {
		return 0, fmt.Errorf("pgrepo: count sandboxes: %w", err)
	}
	return n, nil
}

// deleteExpired removes, in order, the rows that have no foreign key to a
// sandbox, then the sandboxes, whose deletion cascades to keys, accounts,
// payments, and idempotency records.
var deleteExpired = []string{
	`DELETE FROM api_entries WHERE account_id IN (SELECT a.id FROM api_accounts a
		JOIN api_sandboxes s ON s.id = a.sandbox_id WHERE s.expires_at <= $1)`,
	`DELETE FROM api_balances WHERE account_id IN (SELECT a.id FROM api_accounts a
		JOIN api_sandboxes s ON s.id = a.sandbox_id WHERE s.expires_at <= $1)`,
	`DELETE FROM api_transitions WHERE txn_id IN (SELECT p.id FROM api_payments p
		JOIN api_sandboxes s ON s.id = p.sandbox_id WHERE s.expires_at <= $1)`,
	`DELETE FROM api_outcomes WHERE txn_id IN (SELECT p.id FROM api_payments p
		JOIN api_sandboxes s ON s.id = p.sandbox_id WHERE s.expires_at <= $1)`,
}

// DeleteExpired implements api.SandboxRepo in one transaction.
func (r *Repo) DeleteExpired(ctx context.Context, now time.Time) (int, error) {
	var n int64
	err := pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
		for _, q := range deleteExpired {
			if _, err := tx.Exec(ctx, q, now); err != nil {
				return err
			}
		}
		tag, err := tx.Exec(ctx, `DELETE FROM api_sandboxes WHERE expires_at <= $1`, now)
		n = tag.RowsAffected()
		return err
	})
	if err != nil {
		return 0, fmt.Errorf("pgrepo: delete expired: %w", err)
	}
	return int(n), nil
}

// LookupKey implements api.KeyRepo.
func (r *Repo) LookupKey(ctx context.Context, id string) (api.KeyRecord, api.Sandbox, error) {
	var k api.KeyRecord
	var s api.Sandbox
	var mac []byte
	var sandbox int64
	err := r.pool.QueryRow(ctx, `SELECT k.id, k.mac, s.id, s.created_at, s.expires_at, s.origin
		FROM api_keys k JOIN api_sandboxes s ON s.id = k.sandbox_id WHERE k.id = $1`, id).
		Scan(&k.ID, &mac, &sandbox, &s.CreatedAt, &s.ExpiresAt, &s.Origin)
	if err != nil {
		return k, s, fmt.Errorf("pgrepo: lookup key: %w", mapErr(err))
	}
	copy(k.MAC[:], mac)
	k.Sandbox, s.ID = core.TenantID(sandbox), core.TenantID(sandbox)
	return k, s, nil
}

// Account implements api.AccountRepo.
func (r *Repo) Account(ctx context.Context, id core.AccountID) (api.Account, error) {
	var sandbox, opening int64
	a := api.Account{ID: id}
	err := r.pool.QueryRow(ctx, `SELECT sandbox_id, label, opening FROM api_accounts WHERE id = $1`, int64(id)).
		Scan(&sandbox, &a.Label, &opening)
	if err != nil {
		return a, fmt.Errorf("pgrepo: account: %w", mapErr(err))
	}
	a.Sandbox, a.Opening = core.TenantID(sandbox), core.Paise(opening)
	return a, nil
}
