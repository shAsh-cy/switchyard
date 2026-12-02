//go:build pg

package runtime_test

import (
	"testing"

	"github.com/shAsh-cy/switchyard/internal/runtime/runtimetest"
)

// TestSandboxPathsOnPostgreSQL runs every scenario payee on the
// internal/core actors with pgstore. Run it with scripts/with-postgres.sh
// and the pg build tag.
func TestSandboxPathsOnPostgreSQL(t *testing.T) {
	runRealPaths(t, runtimetest.PGStores(t))
}
