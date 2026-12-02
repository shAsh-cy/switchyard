package api

import (
	"context"
	"fmt"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/runtime"
)

// ScenarioRestorer binds a scenario to a payment already in flight.
type ScenarioRestorer interface {
	Restore(txn core.TxnID, sc runtime.Scenario)
}

// RestoreScenarios binds the scenario of every stored payment that has no
// outcome yet, up to limit, so a payment in flight when the process stopped
// keeps its scenario when its actors resume it. Call it before the actors
// start. It returns the number of payments restored.
func RestoreScenarios(ctx context.Context, payments PaymentRepo, reg ScenarioRestorer, limit int) (int, error) {
	pending, err := payments.PendingScenarios(ctx, limit)
	if err != nil {
		return 0, fmt.Errorf("api: restore scenarios: %w", err)
	}
	for txn, sc := range pending {
		reg.Restore(txn, sc)
	}
	return len(pending), nil
}
