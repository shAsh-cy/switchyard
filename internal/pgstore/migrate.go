package pgstore

import (
	"context"
	"embed"
	"errors"
	"fmt"
	"io/fs"
	"path"
	"slices"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed migrations/*.sql
var migrationFiles embed.FS

// migrationLockKey is the pg_advisory_xact_lock key that serialises
// concurrent Migrate calls against one database. The value spells "SWYD".
const migrationLockKey int64 = 0x53575944

// ErrMigration reports invalid embedded migrations or a database whose
// schema is newer than this binary.
var ErrMigration = errors.New("pgstore: migration")

// migration is one embedded SQL file. Files are named NNNN_name.sql and
// versions count up from 1 without gaps.
type migration struct {
	name    string
	sql     string
	version int64
}

const (
	createMigrationsTable = `CREATE TABLE IF NOT EXISTS schema_migrations (
    version    bigint      PRIMARY KEY,
    name       text        NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now()
)`
	selectAppliedVersions = `SELECT version FROM schema_migrations ORDER BY version`
	insertAppliedVersion  = `INSERT INTO schema_migrations (version, name) VALUES ($1, $2)`
)

// Migrate applies every embedded migration that the database has not yet
// applied, in version order, inside one transaction. A transaction-scoped
// advisory lock makes concurrent calls safe: later callers wait, then find
// the migrations applied. Migrate fails with ErrMigration if the database
// records a version this binary does not know.
func Migrate(ctx context.Context, pool *pgxpool.Pool) error {
	ms, err := loadMigrations(migrationFiles)
	if err != nil {
		return err
	}
	err = pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error { return applyMigrations(ctx, tx, ms) })
	if err != nil {
		return fmt.Errorf("pgstore: migrate: %w", err)
	}
	return nil
}

func applyMigrations(ctx context.Context, tx pgx.Tx, ms []migration) error {
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, migrationLockKey); err != nil {
		return fmt.Errorf("lock: %w", err)
	}
	if _, err := tx.Exec(ctx, createMigrationsTable); err != nil {
		return fmt.Errorf("create schema_migrations: %w", err)
	}
	applied, err := appliedVersions(ctx, tx)
	if err != nil {
		return err
	}
	for _, v := range applied {
		if v < 1 || v > int64(len(ms)) {
			return fmt.Errorf("%w: database has version %d, this binary knows 1 to %d", ErrMigration, v, len(ms))
		}
	}
	for _, m := range ms {
		if slices.Contains(applied, m.version) {
			continue
		}
		if _, err := tx.Exec(ctx, m.sql, pgx.QueryExecModeSimpleProtocol); err != nil {
			return fmt.Errorf("apply %s: %w", m.name, err)
		}
		if _, err := tx.Exec(ctx, insertAppliedVersion, m.version, m.name); err != nil {
			return fmt.Errorf("record %s: %w", m.name, err)
		}
	}
	return nil
}

func appliedVersions(ctx context.Context, tx pgx.Tx) ([]int64, error) {
	rows, err := tx.Query(ctx, selectAppliedVersions)
	if err != nil {
		return nil, fmt.Errorf("read schema_migrations: %w", err)
	}
	versions, err := pgx.CollectRows(rows, pgx.RowTo[int64])
	if err != nil {
		return nil, fmt.Errorf("read schema_migrations: %w", err)
	}
	return versions, nil
}

// loadMigrations reads and validates the migrations in fsys, sorted by
// version.
func loadMigrations(fsys fs.FS) ([]migration, error) {
	names, err := fs.Glob(fsys, "migrations/*.sql")
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrMigration, err)
	}
	slices.Sort(names)
	ms := make([]migration, 0, len(names))
	for i, name := range names {
		m, err := readMigration(fsys, name)
		if err != nil {
			return nil, err
		}
		if m.version != int64(i)+1 {
			return nil, fmt.Errorf("%w: %s has version %d, want %d", ErrMigration, name, m.version, i+1)
		}
		ms = append(ms, m)
	}
	return ms, nil
}

func readMigration(fsys fs.FS, name string) (migration, error) {
	base := path.Base(name)
	prefix, _, ok := strings.Cut(base, "_")
	if !ok {
		return migration{}, fmt.Errorf("%w: %s is not named NNNN_name.sql", ErrMigration, base)
	}
	version, err := strconv.ParseInt(prefix, 10, 64)
	if err != nil {
		return migration{}, fmt.Errorf("%w: %s: %w", ErrMigration, base, err)
	}
	body, err := fs.ReadFile(fsys, name)
	if err != nil {
		return migration{}, fmt.Errorf("%w: %w", ErrMigration, err)
	}
	return migration{name: base, sql: string(body), version: version}, nil
}
