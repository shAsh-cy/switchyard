//go:build pg

package api_test

import (
	"testing"

	"github.com/shAsh-cy/switchyard/internal/api"
	"github.com/shAsh-cy/switchyard/internal/api/pgrepo/pgrepotest"
)

// TestOnPostgreSQL runs the end-to-end API checks with pgrepo in place of
// memrepo. Run it with scripts/with-postgres.sh and the pg build tag.
func TestOnPostgreSQL(t *testing.T) {
	checks := map[string]func(*testing.T, *env){
		"CreateSandboxSeedsAccounts":           checkCreateSandboxSeedsAccounts,
		"PaymentOutcomes":                      checkPaymentOutcomes,
		"GetPayment":                           checkGetPayment,
		"Idempotency":                          checkIdempotency,
		"IdempotencyKeyInFlight":               checkIdempotencyKeyInFlight,
		"AccountPagination":                    checkAccountPagination,
		"CleanupDeletesExpiredSandboxes":       checkCleanupDeletesExpiredSandboxes,
		"AccountsOfAnotherSandboxAreForbidden": checkAccountsOfAnotherSandboxAreForbidden,
	}
	for name, check := range checks {
		t.Run(name, func(t *testing.T) { check(t, newEnvWith(t, api.Config{}, pgrepotest.Open(t))) })
	}
}
