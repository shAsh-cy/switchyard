// Package pgrepo implements the API's repositories on PostgreSQL with pgx.
// Its tables are separate from the actors' storage (internal/pgstore) and
// are created by its embedded migrations, which pgstore.Migrate applies
// (Migrations). It shares the actors' connection pool. All SQL is
// parameterised.
package pgrepo

import (
	"context"
	"embed"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/shAsh-cy/switchyard/internal/api"
	"github.com/shAsh-cy/switchyard/internal/pgstore"
)

//go:embed migrations/*.sql
var migrations embed.FS

// Ledger is the table that records which of the API's migrations a
// database has applied (pgstore.MigrationSet).
const Ledger = "api_schema_migrations"

// adoptLedger copies the versions recorded by the API's earlier ledger,
// api_migrations, whose rows name a migration by its file name without
// ".sql", into Ledger, and drops it, so a database migrated by an earlier
// binary applies nothing twice.
const adoptLedger = `DO $$
BEGIN
    IF to_regclass('api_migrations') IS NOT NULL THEN
        INSERT INTO api_schema_migrations (version, name)
        SELECT split_part(version, '_', 1)::bigint, version || '.sql' FROM api_migrations
        ON CONFLICT (version) DO NOTHING;
        DROP TABLE api_migrations;
    END IF;
END $$`

// Migrations returns the API's migrations, which pgstore.Migrate applies
// with the actors' storage migrations.
func Migrations() pgstore.MigrationSet {
	return pgstore.MigrationSet{Ledger: Ledger, Files: migrations, Adopt: adoptLedger}
}

// uniqueViolation is the SQLSTATE of a unique constraint violation.
const uniqueViolation = "23505"

// Repo implements every repository interface of package api.
type Repo struct {
	pool *pgxpool.Pool
}

// New returns a Repo on pool, which the caller owns and closes. The pool
// should come from pgstore.ParsePoolConfig, which sets the session
// defaults every writer relies on, and Migrations must have been applied
// to its database.
func New(pool *pgxpool.Pool) *Repo { return &Repo{pool: pool} }

// Ping implements api.Pinger.
func (r *Repo) Ping(ctx context.Context) error { return r.pool.Ping(ctx) }

// NextEpoch implements runtime.EpochSource with a sequence, which never
// returns the same value twice.
func (r *Repo) NextEpoch(ctx context.Context) (uint32, error) {
	var e int64
	if err := r.pool.QueryRow(ctx, "SELECT nextval('api_runtime_epoch')").Scan(&e); err != nil {
		return 0, fmt.Errorf("pgrepo: next epoch: %w", err)
	}
	return uint32(e), nil
}

// mapErr turns driver errors into the api package's sentinels.
func mapErr(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return api.ErrNotFound
	}
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == uniqueViolation {
		return fmt.Errorf("%w: %s", api.ErrConflict, pgErr.ConstraintName)
	}
	return err
}
