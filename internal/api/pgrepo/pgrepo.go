// Package pgrepo implements the API's repositories on PostgreSQL with pgx.
// Its schema is separate from the actors' storage (internal/pgstore) and is
// created by embedded migrations when the repository opens. All SQL is
// parameterised.
package pgrepo

import (
	"context"
	"embed"
	"errors"
	"fmt"
	"io/fs"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/shAsh-cy/switchyard/internal/api"
)

//go:embed migrations/*.sql
var migrations embed.FS

// migrationLock is the advisory lock key that serialises migrations.
const migrationLock = 0x5357594152444150 // "SWYARDAP"

// uniqueViolation is the SQLSTATE of a unique constraint violation.
const uniqueViolation = "23505"

// Options configure Open.
type Options struct {
	// StatementTimeout bounds every statement on the server side.
	StatementTimeout time.Duration
	// Schema, if set, is created if missing and used as the search path.
	// Tests use it to isolate runs in one database.
	Schema string
	// SkipMigrate opens the Repo without applying migrations, for an
	// application role that may not change the schema; the migrations
	// must have been applied by the schema owner first.
	SkipMigrate bool
}

// Repo implements every repository interface of package api.
type Repo struct {
	pool *pgxpool.Pool
}

// Open connects to url, applies pending migrations unless
// opt.SkipMigrate is set, and returns a Repo.
func Open(ctx context.Context, url string, opt Options) (*Repo, error) {
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		return nil, fmt.Errorf("pgrepo: parse url: %w", err)
	}
	if opt.StatementTimeout > 0 {
		cfg.ConnConfig.RuntimeParams["statement_timeout"] = strconv.FormatInt(opt.StatementTimeout.Milliseconds(), 10)
	}
	if opt.Schema != "" {
		if err := createSchema(ctx, cfg.ConnConfig, opt.Schema); err != nil {
			return nil, err
		}
		cfg.ConnConfig.RuntimeParams["search_path"] = opt.Schema
	}
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, fmt.Errorf("pgrepo: connect: %w", err)
	}
	r := &Repo{pool: pool}
	if opt.SkipMigrate {
		return r, nil
	}
	if err := r.Migrate(ctx); err != nil {
		pool.Close()
		return nil, err
	}
	return r, nil
}

func createSchema(ctx context.Context, cc *pgx.ConnConfig, schema string) error {
	conn, err := pgx.ConnectConfig(ctx, cc)
	if err != nil {
		return fmt.Errorf("pgrepo: connect: %w", err)
	}
	defer func() { _ = conn.Close(ctx) }()
	_, err = conn.Exec(ctx, "CREATE SCHEMA IF NOT EXISTS "+pgx.Identifier{schema}.Sanitize())
	if err != nil {
		return fmt.Errorf("pgrepo: create schema: %w", err)
	}
	return nil
}

// Close releases the connection pool.
func (r *Repo) Close() { r.pool.Close() }

// Ping implements api.Pinger.
func (r *Repo) Ping(ctx context.Context) error { return r.pool.Ping(ctx) }

// Migrate applies every embedded migration not yet recorded, in name
// order, each in its own transaction, under an advisory lock. Open calls it.
func (r *Repo) Migrate(ctx context.Context) error {
	names, err := fs.Glob(migrations, "migrations/*.sql")
	if err != nil {
		return fmt.Errorf("pgrepo: list migrations: %w", err)
	}
	sort.Strings(names)
	for _, name := range names {
		if err := r.apply(ctx, name); err != nil {
			return err
		}
	}
	return nil
}

func (r *Repo) apply(ctx context.Context, name string) error {
	sql, err := migrations.ReadFile(name)
	if err != nil {
		return fmt.Errorf("pgrepo: read %s: %w", name, err)
	}
	version := strings.TrimSuffix(strings.TrimPrefix(name, "migrations/"), ".sql")
	return pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock($1)", int64(migrationLock)); err != nil {
			return fmt.Errorf("pgrepo: lock: %w", err)
		}
		if _, err := tx.Exec(ctx, `CREATE TABLE IF NOT EXISTS api_migrations (
			version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`); err != nil {
			return fmt.Errorf("pgrepo: migrations table: %w", err)
		}
		tag, err := tx.Exec(ctx, "INSERT INTO api_migrations (version) VALUES ($1) ON CONFLICT DO NOTHING", version)
		if err != nil {
			return fmt.Errorf("pgrepo: record %s: %w", version, err)
		}
		if tag.RowsAffected() == 0 {
			return nil
		}
		if _, err := tx.Exec(ctx, string(sql)); err != nil {
			return fmt.Errorf("pgrepo: apply %s: %w", version, err)
		}
		return nil
	})
}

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
