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

// slowWrite is how long slowModel takes per read-model change.
const slowWrite = 2 * time.Millisecond

// slowModel is a memrepo whose read-model writes are slow, so the
// projector falls behind the actors.
type slowModel struct{ *memrepo.Repo }

func (m slowModel) Apply(ctx context.Context, changes []api.Change) error {
	time.Sleep(time.Duration(len(changes)) * slowWrite)
	return m.Repo.Apply(ctx, changes)
}

// slowStore delays every Update, so an actor commits after the others.
type slowStore struct{ core.Storage }

func (s slowStore) Update(b *core.Batch) error {
	time.Sleep(slowWrite)
	return s.Storage.Update(b)
}

// TestPaymentWaitsForSlowPSP checks that a payment's response, built as
// soon as the switch is terminal, leaves only once the PSP has committed
// the same status, even when the PSP commits slower than everyone else.
func TestPaymentWaitsForSlowPSP(t *testing.T) {
	mem := runtimetest.MemStores()
	stores := func(n core.NodeID) (core.Storage, error) {
		s, err := mem(n)
		if n == core.NodePSP {
			s = slowStore{s}
		}
		return s, err
	}
	checkPaymentOutcomes(t, newEnvStores(t, api.Config{}, memrepo.New(), runtimetest.FakeRoles(), stores))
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
	t.Run("PaymentReadsBack", func(t *testing.T) { checkPaymentReadsBack(t, slow(t, runtimetest.FakeRoles())) })
	t.Run("ScenarioPayees", func(t *testing.T) { checkScenarioPayees(t, slow(t, runtimetest.RealRoles())) })
}
