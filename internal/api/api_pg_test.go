//go:build pg

package api_test

import (
	"testing"

	"github.com/shAsh-cy/switchyard/internal/api"
	"github.com/shAsh-cy/switchyard/internal/api/pgrepo/pgrepotest"
	"github.com/shAsh-cy/switchyard/internal/runtime/runtimetest"
)

// TestOnPostgreSQL runs the end-to-end API checks with pgrepo in place of
// memrepo. Run it with scripts/with-postgres.sh and the pg build tag.
func TestOnPostgreSQL(t *testing.T) {
	checks := map[string]func(*testing.T, *env){
		"CreateSandboxSeedsAccounts":           checkCreateSandboxSeedsAccounts,
		"PaymentOutcomes":                      checkPaymentOutcomes,
		"GetPayment":                           checkGetPayment,
		"PaymentReadsBack":                     checkPaymentReadsBack,
		"AccountPagination":                    checkAccountPagination,
		"CleanupDeletesExpiredSandboxes":       checkCleanupDeletesExpiredSandboxes,
		"AccountsOfAnotherSandboxAreForbidden": checkAccountsOfAnotherSandboxAreForbidden,
		"ListAccounts":                         checkListAccounts,
	}
	for name, check := range checks {
		t.Run(name, func(t *testing.T) { check(t, newEnvWith(t, api.Config{}, pgrepotest.Open(t))) })
	}
}

// TestIdempotencyOnPostgreSQL runs the idempotency checks, which use the
// internal/core actors, with pgrepo in place of memrepo: repeats,
// concurrent requests with one key (run it with -race), and a crash or a
// lost request between the API's accept and the PSP's commit.
func TestIdempotencyOnPostgreSQL(t *testing.T) {
	checks := map[string]func(*testing.T, *env){
		"Idempotency":                  checkIdempotency,
		"ConcurrentSameKeyAndBody":     checkConcurrentSameKeyAndBody,
		"ConcurrentSameKeyOtherBodies": checkConcurrentSameKeyOtherBodies,
	}
	for name, check := range checks {
		t.Run(name, func(t *testing.T) {
			check(t, newEnvOn(t, api.Config{}, pgrepotest.Open(t), runtimetest.RealRoles()))
		})
	}
	t.Run("CrashBeforePSPCommit", func(t *testing.T) { checkCrashBeforePSPCommit(t, pgrepotest.Open(t)) })
	t.Run("RequestLostAfterAccept", func(t *testing.T) { checkRequestLostAfterAccept(t, pgrepotest.Open(t)) })
}

// TestStatusNeverChangesOnPostgreSQL runs concurrent payments, replays,
// and reads on the internal/core actors with pgrepo and pgstore, and checks
// that every answer reports the status the first one did.
func TestStatusNeverChangesOnPostgreSQL(t *testing.T) {
	stores := runtimetest.PGStores(t)
	checkStatusNeverChanges(t, newEnvStores(t, decidedConfig, pgrepotest.Open(t), runtimetest.RealRoles(), stores))
}

// TestReadModelRepairedAfterRestartOnPostgreSQL is the crash test with
// pgrepo and pgstore: the restarted deployment opens new stores on the
// same tables.
func TestReadModelRepairedAfterRestartOnPostgreSQL(t *testing.T) {
	checkReadModelRepairedAfterRestart(t, pgrepotest.Open(t), runtimetest.PGStores(t))
}

// TestReadModelRepairedAfterUnknownOutcomeOnPostgreSQL commits durably and
// reports failure on pgstore, with pgrepo as the read model.
func TestReadModelRepairedAfterUnknownOutcomeOnPostgreSQL(t *testing.T) {
	checkReadModelRepairedAfterUnknownOutcome(t, pgrepotest.Open(t), runtimetest.PGStores(t))
}

// TestScenarioPayeesOnPostgreSQL runs every scenario payee through the API
// on the internal/core actors, with pgrepo and pgstore.
func TestScenarioPayeesOnPostgreSQL(t *testing.T) {
	stores := runtimetest.PGStores(t)
	checkScenarioPayees(t, newEnvStores(t, api.Config{}, pgrepotest.Open(t), runtimetest.RealRoles(), stores))
}

// TestLostOutcomeRepairedOnPostgreSQL is TestLostOutcomeRepaired on pgrepo.
func TestLostOutcomeRepairedOnPostgreSQL(t *testing.T) {
	checkLostOutcomeRepaired(t, pgrepotest.Open(t))
}
