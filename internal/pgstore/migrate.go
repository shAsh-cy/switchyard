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

// storageLedger is the ledger table of the storage migrations.
const storageLedger = "schema_migrations"

// ErrMigration reports invalid migrations or a database whose schema is
// newer than this binary.
var ErrMigration = errors.New("pgstore: migration")

// MigrationSet is one component's migrations and the ledger table that
// records which of them a database has applied. Each component keeps its
// own ledger, so its versions count from 1 independently of the others.
type MigrationSet struct {
	// Ledger names the table that records the applied versions, created if
	// missing as (version bigint PRIMARY KEY, name text, applied_at).
	Ledger string
	// Files holds the migrations as migrations/NNN_name.sql, with versions
	// that count up from 1 without gaps.
	Files fs.FS
	// Adopt, if set, runs after the ledger exists and before it is read. A
	// component that kept its versions elsewhere before uses it to copy
	// them into the ledger, so that nothing it applied is applied again.
	Adopt string
}

// StorageMigrations returns the migrations of the actors' storage tables.
func StorageMigrations() MigrationSet {
	return MigrationSet{Ledger: storageLedger, Files: migrationFiles}
}

// migration is one SQL file of a set.
type migration struct {
	name    string
	sql     string
	version int64
}

// Migrate applies, set by set in the order given, every migration that a
// set's ledger does not record, in version order, all inside one
// transaction. A transaction-scoped advisory lock makes concurrent calls
// safe: later callers wait, then find the migrations applied. Migrate
// fails with ErrMigration, and applies nothing, if a ledger records a
// version its set does not have: the database is newer than this binary.
func Migrate(ctx context.Context, pool *pgxpool.Pool, sets ...MigrationSet) error {
	loaded := make([][]migration, len(sets))
	for i, s := range sets {
		ms, err := loadMigrations(s.Files)
		if err != nil {
			return fmt.Errorf("%s: %w", s.Ledger, err)
		}
		loaded[i] = ms
	}
	err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, migrationLockKey); err != nil {
			return fmt.Errorf("lock: %w", err)
		}
		for i, s := range sets {
			if err := applyMigrations(ctx, tx, s, loaded[i]); err != nil {
				return fmt.Errorf("%s: %w", s.Ledger, err)
			}
		}
		return nil
	})
	if err != nil {
		return fmt.Errorf("pgstore: migrate: %w", err)
	}
	return nil
}

func applyMigrations(ctx context.Context, tx pgx.Tx, s MigrationSet, ms []migration) error {
	ledger := pgx.Identifier{s.Ledger}.Sanitize()
	_, err := tx.Exec(ctx, `CREATE TABLE IF NOT EXISTS `+ledger+` (
    version    bigint      PRIMARY KEY,
    name       text        NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now()
)`)
	if err != nil {
		return fmt.Errorf("create ledger: %w", err)
	}
	if s.Adopt != "" {
		if _, err := tx.Exec(ctx, s.Adopt, pgx.QueryExecModeSimpleProtocol); err != nil {
			return fmt.Errorf("adopt earlier ledger: %w", err)
		}
	}
	applied, err := appliedVersions(ctx, tx, ledger, len(ms))
	if err != nil {
		return err
	}
	for _, m := range ms {
		if slices.Contains(applied, m.version) {
			continue
		}
		if _, err := tx.Exec(ctx, m.sql, pgx.QueryExecModeSimpleProtocol); err != nil {
			return fmt.Errorf("apply %s: %w", m.name, err)
		}
		if _, err := tx.Exec(ctx, `INSERT INTO `+ledger+` (version, name) VALUES ($1, $2)`, m.version, m.name); err != nil {
			return fmt.Errorf("record %s: %w", m.name, err)
		}
	}
	return nil
}

// appliedVersions reads the versions ledger records and fails with
// ErrMigration if one is outside 1 to known.
func appliedVersions(ctx context.Context, tx pgx.Tx, ledger string, known int) ([]int64, error) {
	rows, err := tx.Query(ctx, `SELECT version FROM `+ledger+` ORDER BY version`)
	if err != nil {
		return nil, fmt.Errorf("read ledger: %w", err)
	}
	versions, err := pgx.CollectRows(rows, pgx.RowTo[int64])
	if err != nil {
		return nil, fmt.Errorf("read ledger: %w", err)
	}
	for _, v := range versions {
		if v < 1 || v > int64(known) {
			return nil, fmt.Errorf("%w: database has version %d, this binary knows 1 to %d", ErrMigration, v, known)
		}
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
