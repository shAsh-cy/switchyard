//go:build pg

package pgstore

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// planNode is the part of EXPLAIN (FORMAT JSON) output the test inspects.
type planNode struct {
	NodeType     string     `json:"Node Type"`
	RelationName string     `json:"Relation Name"`
	IndexName    string     `json:"Index Name"`
	Plans        []planNode `json:"Plans"`
}

func (p planNode) walk(visit func(planNode)) {
	visit(p)
	for _, c := range p.Plans {
		c.walk(visit)
	}
}

// populate fills the tables with many namespaces so that the planner's
// statistics describe a shared, populated database, and returns one of them.
func populate(t *testing.T, pool *pgxpool.Pool) int64 {
	t.Helper()
	ctx := context.Background()
	namespaces := make([]int64, 30)
	for i := range namespaces {
		namespaces[i] = nextNamespace()
	}
	stmts := []string{
		`INSERT INTO storage_kv (namespace, node, space, id, value)
		 SELECT ns, n, sp, i, '\x00'::bytea FROM unnest($1::bigint[]) AS ns,
		 generate_series(0, 3) AS n, generate_series(1, 6) AS sp, generate_series(1, 100) AS i`,
		`INSERT INTO storage_journal (namespace, node, seq, record)
		 SELECT ns, n, s, '\x00'::bytea FROM unnest($1::bigint[]) AS ns,
		 generate_series(0, 3) AS n, generate_series(1, 500) AS s`,
	}
	for _, sql := range stmts {
		if _, err := pool.Exec(ctx, sql, namespaces); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := pool.Exec(ctx, `ANALYZE storage_kv, storage_journal`); err != nil {
		t.Fatal(err)
	}
	return namespaces[0]
}

func explain(t *testing.T, conn *pgxpool.Conn, sql string, params [][]byte, oids []uint32) planNode {
	t.Helper()
	rr := conn.Conn().PgConn().ExecParams(context.Background(), "EXPLAIN (FORMAT JSON) "+sql, params, oids, binaryFormat, nil)
	var out []byte
	for rr.NextRow() {
		out = append(out, rr.Values()[0]...)
	}
	if _, err := rr.Close(); err != nil {
		t.Fatalf("EXPLAIN: %v", err)
	}
	var plans []struct{ Plan planNode }
	if err := json.Unmarshal(out, &plans); err != nil || len(plans) != 1 {
		t.Fatalf("EXPLAIN output %s: %v", out, err)
	}
	return plans[0].Plan
}

// TestHotStatementsUseIndexes checks that Update, Load, and Journal never
// scan a populated table sequentially and use the expected primary keys.
func TestHotStatementsUseIndexes(t *testing.T) {
	pool := newPool(t)
	ns := populate(t, pool)
	conn, err := pool.Acquire(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Release()
	m := conn.Conn().TypeMap()

	var b core.Batch
	for i := range uint64(3) {
		b.Put(core.Key{Space: core.SpaceTxn, ID: i}, []byte("v"))
		b.Delete(core.Key{Space: core.SpaceAccount, ID: i + 10})
		b.Append([]byte("r"))
	}
	args := collapse(&b)
	updateParams, err := args.encode(m, ns, 1)
	if err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		name    string
		sql     string
		args    []any
		oids    []uint32
		indexes []string
	}{
		{"update", updateSQL, nil, updateParamOIDs, []string{"storage_journal_pkey", "storage_kv_pkey"}},
		{"load", loadPageSQL, []any{ns, int16(1), int16(core.SpaceAccount), int64(-5), int64(pageRows)},
			[]uint32{pgtype.Int8OID, pgtype.Int2OID, pgtype.Int2OID, pgtype.Int8OID, pgtype.Int8OID}, []string{"storage_kv_pkey"}},
		{"journal", journalPageSQL, []any{ns, int16(1), int64(100), int64(pageRows)},
			[]uint32{pgtype.Int8OID, pgtype.Int2OID, pgtype.Int8OID, pgtype.Int8OID}, []string{"storage_journal_pkey"}},
	}
	for _, tc := range cases {
		params := updateParams
		if tc.args != nil {
			params = encodeAll(t, m, tc.oids, tc.args)
		}
		plan := explain(t, conn, tc.sql, params, tc.oids)
		var used []string
		plan.walk(func(n planNode) {
			if n.NodeType == "Seq Scan" && n.RelationName != "" {
				t.Errorf("%s: sequential scan on %s", tc.name, n.RelationName)
			}
			if n.IndexName != "" && !slices.Contains(used, n.IndexName) {
				used = append(used, n.IndexName)
			}
		})
		slices.Sort(used)
		if !slices.Equal(used, tc.indexes) {
			t.Errorf("%s uses indexes %v, want %v", tc.name, used, tc.indexes)
		}
	}
}

func encodeAll(t *testing.T, m *pgtype.Map, oids []uint32, args []any) [][]byte {
	t.Helper()
	out := make([][]byte, len(args))
	for i, a := range args {
		buf, err := m.Encode(oids[i], pgtype.BinaryFormatCode, a, nil)
		if err != nil {
			t.Fatal(err)
		}
		out[i] = buf
	}
	return out
}

// TestJournalIsAppendOnly checks that even the table owner cannot change
// or remove journal records, and that PUBLIC holds no such privilege.
func TestJournalIsAppendOnly(t *testing.T) {
	ctx := context.Background()
	pool := newPool(t)
	ns := nextNamespace()
	var b core.Batch
	b.Append([]byte("kept"))
	mustUpdate(t, New(pool, ns, core.NodePSP), &b)
	for _, sql := range []string{
		fmt.Sprintf(`UPDATE storage_journal SET record = 'x' WHERE namespace = %d`, ns),
		fmt.Sprintf(`DELETE FROM storage_journal WHERE namespace = %d`, ns),
		`TRUNCATE storage_journal`,
	} {
		err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
			_, err := tx.Exec(ctx, sql)
			return err
		})
		var pgErr *pgconn.PgError
		if !errors.As(err, &pgErr) || pgErr.Code != "23001" {
			t.Errorf("%q = %v, want restrict_violation", sql, err)
		}
	}
	if snap := readAll(t, New(pool, ns, core.NodePSP)); len(snap.journal) != 1 || snap.journal[0] != "kept" {
		t.Fatalf("journal changed: %q", snap.journal)
	}
	for _, priv := range []string{"UPDATE", "DELETE", "TRUNCATE"} {
		var has bool
		if err := pool.QueryRow(ctx, `SELECT has_table_privilege('public', 'storage_journal', $1)`, priv).Scan(&has); err != nil {
			t.Fatal(err)
		}
		if has {
			t.Errorf("PUBLIC has %s on storage_journal", priv)
		}
	}
}

// TestConcurrentMigrate runs Migrate from several pools at once against an
// empty schema; each must succeed and every version must be recorded once.
func TestConcurrentMigrate(t *testing.T) {
	const workers = 8
	ctx := context.Background()
	schema := fmt.Sprintf("migrate_test_%d", nextNamespace())
	admin := newPool(t)
	if _, err := admin.Exec(ctx, `CREATE SCHEMA `+pgx.Identifier{schema}.Sanitize()); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = admin.Exec(ctx, `DROP SCHEMA `+pgx.Identifier{schema}.Sanitize()+` CASCADE`)
	})
	inSchema := func(cfg *pgxpool.Config) { cfg.ConnConfig.RuntimeParams["search_path"] = schema }

	var wg sync.WaitGroup
	errs := make([]error, workers)
	for i := range workers {
		pool := newPool(t, inSchema)
		wg.Add(1)
		go func() {
			defer wg.Done()
			errs[i] = Migrate(ctx, pool, StorageMigrations())
		}()
	}
	wg.Wait()
	if err := errors.Join(errs...); err != nil {
		t.Fatal(err)
	}
	pool := newPool(t, inSchema)
	if err := Migrate(ctx, pool, StorageMigrations()); err != nil {
		t.Fatalf("second Migrate: %v", err)
	}
	ms, _ := loadMigrations(migrationFiles)
	var count, distinct int
	err := pool.QueryRow(ctx, `SELECT count(*), count(DISTINCT version) FROM schema_migrations`).Scan(&count, &distinct)
	if err != nil || count != len(ms) || distinct != len(ms) {
		t.Fatalf("schema_migrations has %d rows, %d versions (err %v), want %d", count, distinct, err, len(ms))
	}

	if _, err := pool.Exec(ctx, `INSERT INTO schema_migrations (version, name) VALUES (9999, 'future')`); err != nil {
		t.Fatal(err)
	}
	if err := Migrate(ctx, pool, StorageMigrations()); !errors.Is(err, ErrMigration) {
		t.Fatalf("Migrate on a newer schema = %v, want ErrMigration", err)
	}
}
