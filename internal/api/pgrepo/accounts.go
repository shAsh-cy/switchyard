package pgrepo

import (
	"context"
	"fmt"
	"math"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/shAsh-cy/switchyard/internal/api"
	"github.com/shAsh-cy/switchyard/internal/core"
)

// Accounts implements api.AccountRepo with one statement.
func (r *Repo) Accounts(ctx context.Context, ids []core.AccountID) ([]api.Account, error) {
	want := make([]int64, len(ids))
	for i, id := range ids {
		want[i] = int64(id)
	}
	rows, err := r.pool.Query(ctx, `SELECT id, sandbox_id, label, opening FROM api_accounts WHERE id = ANY($1)`, want)
	if err != nil {
		return nil, fmt.Errorf("pgrepo: accounts: %w", err)
	}
	out, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (api.Account, error) {
		var id, sandbox, opening int64
		var a api.Account
		err := row.Scan(&id, &sandbox, &a.Label, &opening)
		a.ID, a.Sandbox, a.Opening = core.AccountID(id), core.TenantID(sandbox), core.Paise(opening)
		return a, err
	})
	if err != nil {
		return nil, fmt.Errorf("pgrepo: accounts: %w", err)
	}
	return out, nil
}

// ledgerSQL reads a balance and a page of entries in one statement, so
// both come from one snapshot. It returns one row: the balance, NULL if
// the account has none, and the entries as arrays, newest first, NULL if
// there are none.
const ledgerSQL = `SELECT b.available, b.held, e.seqs, e.txns, e.steps, e.amounts, e.afters, e.ats
FROM (VALUES (1)) AS one
LEFT JOIN api_balances b ON b.account_id = $1
CROSS JOIN LATERAL (
	SELECT array_agg(x.seq ORDER BY x.seq DESC) AS seqs, array_agg(x.txn_id ORDER BY x.seq DESC) AS txns,
		array_agg(x.step ORDER BY x.seq DESC) AS steps, array_agg(x.amount ORDER BY x.seq DESC) AS amounts,
		array_agg(x.balance_after ORDER BY x.seq DESC) AS afters, array_agg(x.at ORDER BY x.seq DESC) AS ats
	FROM (SELECT seq, txn_id, step, amount, balance_after, at FROM api_entries
		WHERE account_id = $1 AND seq < $2 ORDER BY seq DESC LIMIT $3) x
) e`

// Ledger implements api.AccountRepo with one statement.
func (r *Repo) Ledger(ctx context.Context, id core.AccountID, before uint64, limit int) (api.Balance, []api.Entry, error) {
	if before == 0 || before > math.MaxInt64 {
		before = math.MaxInt64
	}
	var avail, held *int64
	var seqs, txns, amounts, afters []int64
	var steps []string
	var ats []time.Time
	err := r.pool.QueryRow(ctx, ledgerSQL, int64(id), int64(before), limit).
		Scan(&avail, &held, &seqs, &txns, &steps, &amounts, &afters, &ats)
	if err != nil {
		return api.Balance{}, nil, fmt.Errorf("pgrepo: ledger: %w", err)
	}
	var bal api.Balance
	if avail != nil && held != nil {
		bal = api.Balance{Available: core.Paise(*avail), Held: core.Paise(*held)}
	}
	if len(seqs) == 0 {
		return bal, nil, nil
	}
	out := make([]api.Entry, len(seqs))
	for i := range seqs {
		out[i] = api.Entry{Seq: uint64(seqs[i]), Txn: core.TxnID(txns[i]), Step: api.Step(steps[i]),
			Amount: core.Paise(amounts[i]), BalanceAfter: core.Paise(afters[i]), At: ats[i]}
	}
	return bal, out, nil
}

// SandboxAccounts implements api.AccountRepo with one statement.
func (r *Repo) SandboxAccounts(ctx context.Context, sandbox core.TenantID) ([]api.AccountBalance, error) {
	rows, err := r.pool.Query(ctx, `SELECT a.id, a.label, a.opening, COALESCE(b.available, 0), COALESCE(b.held, 0)
		FROM api_accounts a LEFT JOIN api_balances b ON b.account_id = a.id
		WHERE a.sandbox_id = $1 ORDER BY a.position, a.id`, int64(sandbox))
	if err != nil {
		return nil, fmt.Errorf("pgrepo: sandbox accounts: %w", err)
	}
	out, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (api.AccountBalance, error) {
		var id, opening, avail, held int64
		ab := api.AccountBalance{Account: api.Account{Sandbox: sandbox}}
		err := row.Scan(&id, &ab.Label, &opening, &avail, &held)
		ab.ID, ab.Opening = core.AccountID(id), core.Paise(opening)
		ab.Balance = api.Balance{Available: core.Paise(avail), Held: core.Paise(held)}
		return ab, err
	})
	if err != nil {
		return nil, fmt.Errorf("pgrepo: sandbox accounts: %w", err)
	}
	return out, nil
}
