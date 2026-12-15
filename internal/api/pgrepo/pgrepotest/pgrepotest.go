// Package pgrepotest opens pgrepo repositories in isolated schemas for tests
// that run under scripts/with-postgres.sh.
package pgrepotest

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"os"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/shAsh-cy/switchyard/internal/api/pgrepo"
	"github.com/shAsh-cy/switchyard/internal/pgstore"
)

// TestURLEnv names the variable that scripts/with-postgres.sh sets.
const TestURLEnv = "SWITCHYARD_TEST_DATABASE_URL"

// Open opens a Repo in a new schema of the test database, with the API's
// migrations applied, and closes its pool when the test ends. It fails the
// test if TestURLEnv is unset: tests that call it carry the pg build tag
// and run under scripts/with-postgres.sh.
func Open(t testing.TB) *pgrepo.Repo {
	t.Helper()
	pool := EmptySchema(t, nil)
	if err := pgstore.Migrate(context.Background(), pool, pgrepo.Migrations()); err != nil {
		t.Fatal(err)
	}
	return pgrepo.New(pool)
}

// EmptySchema returns a pool, configured like the server's
// (pgstore.ParsePoolConfig) and then by configure if not nil, whose
// search path is a new, empty schema of the test database. The pool closes
// and the schema is dropped when the test ends.
func EmptySchema(t testing.TB, configure func(*pgxpool.Config)) *pgxpool.Pool {
	t.Helper()
	ctx := context.Background()
	url := os.Getenv(TestURLEnv)
	if url == "" {
		t.Fatalf("%s is not set; run under scripts/with-postgres.sh", TestURLEnv)
	}
	cfg, err := pgstore.ParsePoolConfig(url)
	if err != nil {
		t.Fatal(err)
	}
	var b [8]byte
	_, _ = rand.Read(b[:])
	schema := pgx.Identifier{"t_" + hex.EncodeToString(b[:])}.Sanitize()
	admin, err := pgx.ConnectConfig(ctx, cfg.ConnConfig.Copy())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = admin.Close(ctx) }()
	if _, err := admin.Exec(ctx, "CREATE SCHEMA "+schema); err != nil {
		t.Fatal(err)
	}
	cfg.ConnConfig.RuntimeParams["search_path"] = schema
	if configure != nil {
		configure(cfg)
	}
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), "DROP SCHEMA "+schema+" CASCADE")
		pool.Close()
	})
	return pool
}
