//go:build pg

package pgrepo

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/shAsh-cy/switchyard/internal/api"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/runtime"
)

// statementTracer records the SQL and arguments of every statement the
// repository sends while it is on.
type statementTracer struct {
	mu    sync.Mutex
	on    bool
	stmts []tracedStatement
}

type tracedStatement struct {
	sql  string
	args []any
}

func (s *statementTracer) TraceQueryStart(ctx context.Context, _ *pgx.Conn, d pgx.TraceQueryStartData) context.Context {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.on {
		s.stmts = append(s.stmts, tracedStatement{sql: d.SQL, args: slices.Clone(d.Args)})
	}
	return ctx
}

func (*statementTracer) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}

func (*statementTracer) TraceBatchStart(ctx context.Context, _ *pgx.Conn, _ pgx.TraceBatchStartData) context.Context {
	return ctx
}

// TraceBatchQuery records each statement of a batch like a single one.
func (s *statementTracer) TraceBatchQuery(_ context.Context, _ *pgx.Conn, d pgx.TraceBatchQueryData) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.on {
		s.stmts = append(s.stmts, tracedStatement{sql: d.SQL, args: slices.Clone(d.Args)})
	}
}

func (*statementTracer) TraceBatchEnd(context.Context, *pgx.Conn, pgx.TraceBatchEndData) {}

func (s *statementTracer) set(on bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.on = on
}

// openTraced opens a Repo in a new schema on a pool whose statements t
// records, and drops the schema when the test ends.
func openTraced(t *testing.T, tracer *statementTracer) *Repo {
	t.Helper()
	ctx := context.Background()
	url := os.Getenv("SWITCHYARD_TEST_DATABASE_URL")
	if url == "" {
		t.Fatal("SWITCHYARD_TEST_DATABASE_URL is not set; run under scripts/with-postgres.sh")
	}
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		t.Fatal(err)
	}
	var b [8]byte
	_, _ = rand.Read(b[:])
	schema := "x_" + hex.EncodeToString(b[:])
	if err := createSchema(ctx, cfg.ConnConfig, schema); err != nil {
		t.Fatal(err)
	}
	cfg.ConnConfig.RuntimeParams["search_path"] = schema
	cfg.ConnConfig.Tracer = tracer
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), "DROP SCHEMA "+pgx.Identifier{schema}.Sanitize()+" CASCADE")
		pool.Close()
	})
	r := &Repo{pool: pool}
	if err := r.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	return r
}

// populateRepo fills every table with rows of many sandboxes, so that the
// planner's statistics describe a shared, busy database. Test rows use
// identifiers outside these ranges.
var populateRepo = []string{
	`INSERT INTO api_sandboxes SELECT g, now(), now() + interval '1 day', 'origin' || (g % 500)
	 FROM generate_series(1, 20000) g`,
	`INSERT INTO api_keys SELECT 'key' || g, g, '\x00' FROM generate_series(1, 20000) g`,
	`INSERT INTO api_accounts SELECT g, (g % 20000) + 1, 'label', 0 FROM generate_series(1, 120000) g`,
	`INSERT INTO api_balances SELECT g, 0, 0, 5 FROM generate_series(1, 120000) g`,
	`INSERT INTO api_entries SELECT ((g - 1) % 60000) + 1, ((g - 1) / 60000) + 1, g, 'reserve', 1, 1, now()
	 FROM generate_series(1, 300000) g`,
	`INSERT INTO api_payments SELECT g, (g % 20000) + 1, g, g + 1, 1, 0, now() FROM generate_series(1, 100000) g`,
	`INSERT INTO api_transitions (txn_id, state, at, cause) SELECT (g % 100000) + 1, 1, now(), 'cause'
	 FROM generate_series(1, 300000) g`,
	`INSERT INTO api_outcomes SELECT g, 1 FROM generate_series(1, 100000) g`,
	`INSERT INTO api_idempotency SELECT 'key' || ((g % 20000) + 1), 'idem' || g, g, '\x00', now(), 200, '\x00'
	 FROM generate_series(1, 100000) g`,
	`ANALYZE`,
}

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

// hotStatements lists, for every statement the API sends while serving
// requests or projecting events, the indexes its plan must use. A
// statement is identified by a fragment of its SQL. Inserts without a
// conflict target read nothing and list no index.
var hotStatements = []struct {
	fragment string
	indexes  []string
}{
	{"SELECT count(*) FROM api_sandboxes", []string{"api_sandboxes_origin"}},
	{"FROM api_keys k JOIN api_sandboxes s", []string{"api_keys_pkey", "api_sandboxes_pkey"}},
	{"FROM api_accounts WHERE id", []string{"api_accounts_pkey"}},
	{"SELECT count(*) FROM api_payments", []string{"api_payments_sandbox"}},
	{"INSERT INTO api_idempotency", nil},
	{"FROM api_idempotency WHERE key_id = $1 AND key = $2 FOR UPDATE", []string{"api_idempotency_pkey"}},
	{"UPDATE api_idempotency SET locked_until", []string{"api_idempotency_pkey"}},
	{"UPDATE api_idempotency SET response_status", []string{"api_idempotency_pkey"}},
	{"DELETE FROM api_idempotency", []string{"api_idempotency_pkey"}},
	{"INSERT INTO api_payments", nil},
	{"FROM api_payments p LEFT JOIN api_outcomes o", []string{"api_payments_pkey", "api_outcomes_pkey"}},
	{"FROM api_transitions WHERE txn_id", []string{"api_transitions_txn"}},
	{"FROM api_balances WHERE account_id", []string{"api_balances_pkey"}},
	{"FROM api_entries", []string{"api_entries_pkey"}},
	// One statement updates the balance and appends the entry.
	{"INSERT INTO api_balances", nil},
	{"INSERT INTO api_transitions", nil},
	{"INSERT INTO api_outcomes", nil},
	{"SELECT payer FROM api_payments", []string{"api_payments_pkey"}},
}

// exerciseRepo sends every hot statement once, against populated tables.
func exerciseRepo(t *testing.T, r *Repo) {
	t.Helper()
	ctx := context.Background()
	now := time.Now()
	const sandbox, acct, fresh, txn = 5, 5, 120000, 5
	steps := []func() error{
		func() error { _, err := r.CountActiveSandboxes(ctx, "origin7", now); return err },
		func() error { _, _, err := r.LookupKey(ctx, "key5"); return err },
		func() error { _, err := r.Account(ctx, acct); return err },
		func() error { _, err := r.CountPayments(ctx, sandbox); return err },
		func() error { return idempotencyRoundTrip(ctx, r, now) },
		func() error {
			return r.CreatePayment(ctx, api.Payment{ID: 1 << 40, Sandbox: sandbox, Payer: 1, Payee: 2, Amount: 1, CreatedAt: now})
		},
		func() error { _, err := r.Payment(ctx, txn); return err },
		func() error { _, err := r.Balance(ctx, acct); return err },
		func() error { _, err := r.Entries(ctx, acct, 4, 20); return err },
		func() error {
			return r.ApplyDelta(ctx, fresh, api.Delta{Txn: txn, Step: api.StepReserve, Available: -1, Held: 1, At: now})
		},
		func() error {
			return r.AppendTransition(ctx, txn, runtime.Transition{State: core.SwitchDebitReserved, At: now, Cause: "probe"})
		},
		func() error { return r.SetOutcome(ctx, txn, core.StatusCompleted) },
		func() error { _, err := r.PayerOf(ctx, txn); return err },
	}
	for i, step := range steps {
		if err := step(); err != nil {
			t.Fatalf("step %d: %v", i, err)
		}
	}
}

// idempotencyRoundTrip takes a new key, finds it in flight, takes it over
// after its lock expires, completes it, and releases another.
func idempotencyRoundTrip(ctx context.Context, r *Repo, now time.Time) error {
	rec := api.IdemRecord{KeyID: "key5", Key: "probe", Hash: 1 << 40, LockedUntil: now.Add(time.Minute)}
	for _, at := range []time.Time{now, now, now.Add(2 * time.Minute)} {
		if _, _, err := r.Begin(ctx, rec, at); err != nil {
			return err
		}
	}
	if err := r.Complete(ctx, rec.KeyID, rec.Key, api.StoredResponse{Status: 200, Body: []byte("{}")}); err != nil {
		return err
	}
	return r.Release(ctx, "key6", "idem6")
}

// TestHotStatementsUseIndexes records every statement the repository sends
// for the API's hot paths, runs EXPLAIN on each with its real arguments
// against populated tables, and requires that no plan scans a table
// sequentially and that each uses the indexes listed in hotStatements.
func TestHotStatementsUseIndexes(t *testing.T) {
	tracer := &statementTracer{}
	r := openTraced(t, tracer)
	ctx := context.Background()
	for _, sql := range populateRepo {
		if _, err := r.pool.Exec(ctx, sql); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
	}
	tracer.set(true)
	exerciseRepo(t, r)
	tracer.set(false)

	seen := make([]bool, len(hotStatements))
	for _, st := range tracer.stmts {
		if isTransactionControl(st.sql) {
			continue
		}
		i := slices.IndexFunc(hotStatements, func(h struct {
			fragment string
			indexes  []string
		}) bool {
			return strings.Contains(oneLine(st.sql), h.fragment)
		})
		if i < 0 {
			t.Errorf("statement not listed in hotStatements: %s", oneLine(st.sql))
			continue
		}
		seen[i] = true
		checkPlan(t, r.pool, st, hotStatements[i].indexes)
	}
	for i, ok := range seen {
		if !ok {
			t.Errorf("hot statement never sent: %s", hotStatements[i].fragment)
		}
	}
}

func isTransactionControl(sql string) bool {
	switch strings.ToLower(strings.TrimSpace(sql)) {
	case "begin", "commit", "rollback":
		return true
	}
	return false
}

func oneLine(sql string) string { return strings.Join(strings.Fields(sql), " ") }

// checkPlan explains st and checks its plan.
func checkPlan(t *testing.T, pool *pgxpool.Pool, st tracedStatement, want []string) {
	t.Helper()
	var out []byte
	if err := pool.QueryRow(context.Background(), "EXPLAIN (FORMAT JSON) "+st.sql, st.args...).Scan(&out); err != nil {
		t.Fatalf("EXPLAIN %s: %v", oneLine(st.sql), err)
	}
	var plans []struct{ Plan planNode }
	if err := json.Unmarshal(out, &plans); err != nil || len(plans) != 1 {
		t.Fatalf("EXPLAIN output %s: %v", out, err)
	}
	var used []string
	plans[0].Plan.walk(func(n planNode) {
		if n.NodeType == "Seq Scan" {
			t.Errorf("sequential scan of %s in %s", n.RelationName, oneLine(st.sql))
		}
		if n.IndexName != "" {
			used = append(used, n.IndexName)
		}
	})
	for _, idx := range want {
		if !slices.Contains(used, idx) {
			t.Errorf("%s: plan uses %v, want %s\n%s", oneLine(st.sql), used, idx, out)
		}
	}
}
