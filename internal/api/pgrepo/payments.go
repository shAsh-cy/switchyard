package pgrepo

import (
	"context"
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

// paymentSQL reads a payment, its outcome, and its transitions in one
// statement, so all three come from one snapshot. The transitions come as
// arrays in trail order, NULL if there are none.
const paymentSQL = `SELECT p.sandbox_id, p.payer, p.payee, p.amount, p.scenario, p.created_at, o.status,
	t.states, t.ats, t.causes
FROM api_payments p LEFT JOIN api_outcomes o ON o.txn_id = p.id
CROSS JOIN LATERAL (
	SELECT array_agg(x.state ORDER BY x.id) AS states, array_agg(x.at ORDER BY x.id) AS ats,
		array_agg(x.cause ORDER BY x.id) AS causes
	FROM api_transitions x WHERE x.txn_id = p.id
) t
WHERE p.id = $1`

// Payment implements api.PaymentRepo with one statement.
func (r *Repo) Payment(ctx context.Context, id core.TxnID) (api.Payment, error) {
	p := api.Payment{ID: id, Status: core.StatusPending}
	var sandbox, payer, payee, amount int64
	var scenario int16
	var status *int16
	var states []int16
	var ats []time.Time
	var causes []string
	err := r.pool.QueryRow(ctx, paymentSQL, int64(id)).
		Scan(&sandbox, &payer, &payee, &amount, &scenario, &p.CreatedAt, &status, &states, &ats, &causes)
	if err != nil {
		return p, fmt.Errorf("pgrepo: payment: %w", mapErr(err))
	}
	p.Sandbox, p.Payer, p.Payee, p.Amount = core.TenantID(sandbox), core.AccountID(payer), core.AccountID(payee), core.Paise(amount)
	p.Scenario = runtime.Scenario(scenario)
	if status != nil {
		p.Status = core.PaymentStatus(*status)
	}
	if len(states) > 0 {
		p.Transitions = make([]runtime.Transition, len(states))
		for i := range states {
			p.Transitions[i] = runtime.Transition{State: core.SwitchState(states[i]), At: ats[i], Cause: causes[i]}
		}
	}
	return p, nil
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

// UnsettledPayments implements api.RepairModel.
func (r *Repo) UnsettledPayments(ctx context.Context) (map[core.TxnID]api.Unsettled, error) {
	rows, err := r.pool.Query(ctx, `SELECT p.id, COALESCE(l.state, $1), o.txn_id IS NOT NULL
		FROM api_payments p LEFT JOIN LATERAL (SELECT t.state FROM api_transitions t
			WHERE t.txn_id = p.id ORDER BY t.id DESC LIMIT 1) l ON true
		LEFT JOIN api_outcomes o ON o.txn_id = p.id
		WHERE o.txn_id IS NULL OR l.state IS NULL OR l.state NOT IN ($2, $3, $4)`,
		int16(core.SwitchNone), int16(core.SwitchCompleted), int16(core.SwitchFailed), int16(core.SwitchReversed))
	if err != nil {
		return nil, fmt.Errorf("pgrepo: unsettled payments: %w", err)
	}
	out := map[core.TxnID]api.Unsettled{}
	var id int64
	var state int16
	var hasOutcome bool
	_, err = pgx.ForEachRow(rows, []any{&id, &state, &hasOutcome}, func() error {
		out[core.TxnID(id)] = api.Unsettled{Last: core.SwitchState(state), HasOutcome: hasOutcome}
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("pgrepo: unsettled payments: %w", err)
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
