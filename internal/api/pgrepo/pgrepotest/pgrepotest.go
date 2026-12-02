// Package pgrepotest opens pgrepo repositories in isolated schemas for tests
// that run under scripts/with-postgres.sh.
package pgrepotest

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"os"
	"testing"
	"time"

	"github.com/shAsh-cy/switchyard/internal/api/pgrepo"
)

// TestURLEnv names the variable that scripts/with-postgres.sh sets.
const TestURLEnv = "SWITCHYARD_TEST_DATABASE_URL"

// testStatementTimeout bounds statements in tests.
const testStatementTimeout = 5 * time.Second

// Open opens a Repo in a new schema of the test database and closes it
// when the test ends. It fails the test if TestURLEnv is unset: tests that
// call it carry the pg build tag and run under scripts/with-postgres.sh.
func Open(t testing.TB) *pgrepo.Repo {
	t.Helper()
	url := os.Getenv(TestURLEnv)
	if url == "" {
		t.Fatalf("%s is not set; run under scripts/with-postgres.sh", TestURLEnv)
	}
	var b [8]byte
	_, _ = rand.Read(b[:])
	r, err := pgrepo.Open(context.Background(), url, pgrepo.Options{StatementTimeout: testStatementTimeout, Schema: "t_" + hex.EncodeToString(b[:])})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(r.Close)
	return r
}
