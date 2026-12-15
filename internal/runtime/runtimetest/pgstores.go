//go:build pg

package runtimetest

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"os"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/pgstore"
	"github.com/shAsh-cy/switchyard/internal/runtime"
)

// TestURLEnv names the variable that scripts/with-postgres.sh sets.
const TestURLEnv = "SWITCHYARD_TEST_DATABASE_URL"

// PGStores returns a store source on the PostgreSQL test database, in a
// new pgstore namespace, after applying the pgstore migrations. The pool
// closes when the test ends. It fails the test if TestURLEnv is unset.
func PGStores(t testing.TB) runtime.StoreFor {
	t.Helper()
	url := os.Getenv(TestURLEnv)
	if url == "" {
		t.Fatalf("%s is not set; run under scripts/with-postgres.sh", TestURLEnv)
	}
	cfg, err := pgstore.ParsePoolConfig(url)
	if err != nil {
		t.Fatal(err)
	}
	pool, err := pgxpool.NewWithConfig(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if err := pgstore.Migrate(context.Background(), pool, pgstore.StorageMigrations()); err != nil {
		t.Fatal(err)
	}
	var b [8]byte
	_, _ = rand.Read(b[:])
	namespace := int64(binary.LittleEndian.Uint64(b[:]) >> 1)
	return func(n core.NodeID) (core.Storage, error) { return pgstore.New(pool, namespace, n), nil }
}
