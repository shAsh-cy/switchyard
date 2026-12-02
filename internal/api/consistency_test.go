package api_test

import (
	"context"
	"testing"
	"time"

	"github.com/shAsh-cy/switchyard/internal/api"
	"github.com/shAsh-cy/switchyard/internal/api/memrepo"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/runtime"
	"github.com/shAsh-cy/switchyard/internal/runtime/runtimetest"
)

// slowWrite is how long each read-model write of slowModel takes.
const slowWrite = 2 * time.Millisecond

// slowModel is a memrepo whose read-model writes are slow, so the
// projector falls behind the actors.
type slowModel struct{ *memrepo.Repo }

func (m slowModel) ApplyDelta(ctx context.Context, a core.AccountID, d api.Delta) error {
	time.Sleep(slowWrite)
	return m.Repo.ApplyDelta(ctx, a, d)
}

func (m slowModel) AppendTransition(ctx context.Context, txn core.TxnID, t runtime.Transition) error {
	time.Sleep(slowWrite)
	return m.Repo.AppendTransition(ctx, txn, t)
}

func (m slowModel) SetOutcome(ctx context.Context, txn core.TxnID, st core.PaymentStatus) error {
	time.Sleep(slowWrite)
	return m.Repo.SetOutcome(ctx, txn, st)
}

// TestReadYourWritesWithSlowReadModel checks that what POST /v1/sandboxes
// and POST /v1/payments report is visible to an immediate read, even when
// the read model lags the actors.
func TestReadYourWritesWithSlowReadModel(t *testing.T) {
	slow := func(t *testing.T, roles runtime.Roles) *env {
		return newEnvOn(t, api.Config{}, slowModel{memrepo.New()}, roles)
	}
	// The fake actors settle without timers, so these run with the
	// default wait; the scenario payees drive the real actors' deadlines.
	t.Run("CreateSandboxSeedsAccounts", func(t *testing.T) {
		checkCreateSandboxSeedsAccounts(t, slow(t, runtimetest.FakeRoles()))
	})
	t.Run("PaymentOutcomes", func(t *testing.T) { checkPaymentOutcomes(t, slow(t, runtimetest.FakeRoles())) })
	t.Run("ScenarioPayees", func(t *testing.T) { checkScenarioPayees(t, slow(t, runtimetest.RealRoles())) })
}
