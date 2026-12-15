//go:build pg

package pgrepo_test

import (
	"context"
	"errors"
	"io/fs"
	"slices"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/shAsh-cy/switchyard/internal/api/pgrepo"
	"github.com/shAsh-cy/switchyard/internal/api/pgrepo/pgrepotest"
	"github.com/shAsh-cy/switchyard/internal/api/repotest"
	"github.com/shAsh-cy/switchyard/internal/pgstore"
	"github.com/shAsh-cy/switchyard/internal/runtime"
)

func TestConformance(t *testing.T) {
	repotest.Run(t, func(t *testing.T) repotest.Repo { return pgrepotest.Open(t) })
}

func TestEpochsNeverRepeat(t *testing.T) {
	r := pgrepotest.Open(t)
	seen := map[uint32]bool{}
	for range 5 {
		e, err := r.NextEpoch(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		if e == 0 || e > runtime.MaxEpoch || seen[e] {
			t.Fatalf("epoch %d reused or out of range", e)
		}
		seen[e] = true
	}
}

// TestMigrateUpgradesAnEarlierLedger builds the schema as the previous
// binary left it, with API migrations 001 to 003 recorded in
// api_migrations by file name, and checks that Migrate applies only the
// later ones, keeps the data, adopts the earlier versions into
// pgrepo.Ledger, applies nothing the second time, and refuses a database
// that records a version this binary does not know.
func TestMigrateUpgradesAnEarlierLedger(t *testing.T) {
	ctx := context.Background()
	pool := pgrepotest.EmptySchema(t, nil)
	exec := func(sql string) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, pgx.QueryExecModeSimpleProtocol); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
	}
	if err := pgstore.Migrate(ctx, pool, pgstore.StorageMigrations()); err != nil {
		t.Fatal(err)
	}
	exec(`CREATE TABLE api_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`)
	for _, name := range []string{"001_init", "002_drop_idempotency", "003_journal_repair"} {
		sql, err := fs.ReadFile(pgrepo.Migrations().Files, "migrations/"+name+".sql")
		if err != nil {
			t.Fatal(err)
		}
		exec(string(sql))
		exec(`INSERT INTO api_migrations (version) VALUES ('` + name + `')`)
	}
	exec(`INSERT INTO api_sandboxes VALUES (7, now(), now() + interval '1 hour', 'o')`)
	exec(`INSERT INTO api_accounts VALUES (70, 7, 'kept', 1)`)

	sets := []pgstore.MigrationSet{pgstore.StorageMigrations(), pgrepo.Migrations()}
	for range 2 {
		if err := pgstore.Migrate(ctx, pool, sets...); err != nil {
			t.Fatal(err)
		}
	}
	rows, err := pool.Query(ctx, `SELECT version FROM `+pgrepo.Ledger+` ORDER BY version`)
	if err != nil {
		t.Fatal(err)
	}
	versions, err := pgx.CollectRows(rows, pgx.RowTo[int64])
	if err != nil || !slices.Equal(versions, []int64{1, 2, 3, 4}) {
		t.Fatalf("ledger = %v, %v", versions, err)
	}
	var earlier *string
	if err := pool.QueryRow(ctx, `SELECT to_regclass('api_migrations')::text`).Scan(&earlier); err != nil || earlier != nil {
		t.Fatalf("api_migrations = %v, %v; want it dropped", earlier, err)
	}
	accts, err := pgrepo.New(pool).SandboxAccounts(ctx, 7)
	if err != nil || len(accts) != 1 || accts[0].Label != "kept" {
		t.Fatalf("accounts after the upgrade = %+v, %v", accts, err)
	}
	exec(`INSERT INTO ` + pgrepo.Ledger + ` (version, name) VALUES (99, 'future')`)
	if err := pgstore.Migrate(ctx, pool, sets...); !errors.Is(err, pgstore.ErrMigration) {
		t.Fatalf("Migrate on a newer schema = %v, want ErrMigration", err)
	}
}
