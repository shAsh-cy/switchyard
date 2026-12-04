//go:build pg

package pgstore

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/shAsh-cy/switchyard/internal/core"
)

var fenceKey = core.Key{Space: core.SpaceAccount, ID: 1}

// fencedPair returns two Stores of one node: old, which has written
// "before" and holds generation 1, and fresh, not yet fenced.
func fencedPair(t *testing.T) (old, fresh *Store) {
	t.Helper()
	ns := nextNamespace()
	old = New(newPool(t), ns, core.FirstBank)
	if err := old.Fence(); err != nil {
		t.Fatal(err)
	}
	var b core.Batch
	b.Put(fenceKey, []byte("before"))
	mustUpdate(t, old, &b)
	return old, New(newPool(t), ns, core.FirstBank)
}

// heldTx begins a transaction on a connection of its own, as a server-side
// transaction that outlives its client would run.
func heldTx(t *testing.T) pgx.Tx {
	t.Helper()
	tx, err := newPool(t).Begin(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = tx.Rollback(context.Background()) })
	return tx
}

func checkGeneration(tx pgx.Tx, s *Store) error {
	_, err := tx.Exec(context.Background(), checkGenerationSQL, s.namespace, s.node, s.generation.Load())
	return err
}

func putValue(t *testing.T, tx pgx.Tx, s *Store, v string) {
	t.Helper()
	_, err := tx.Exec(context.Background(), `INSERT INTO storage_kv (namespace, node, space, id, value)
		VALUES ($1, $2, $3, $4, $5) ON CONFLICT (namespace, node, space, id) DO UPDATE SET value = EXCLUDED.value`,
		s.namespace, s.node, int16(fenceKey.Space), encodeID(fenceKey.ID), []byte(v))
	if err != nil {
		t.Fatal(err)
	}
}

// TestLateCommitOfOldGenerationFails holds a transaction of the old
// generation open across the new generation's Fence, then lets it reach its
// generation check and commit: it must fail, and the state the new
// generation recovered must stay as it was.
func TestLateCommitOfOldGenerationFails(t *testing.T) {
	ctx := context.Background()
	old, fresh := fencedPair(t)
	tx := heldTx(t)
	putValue(t, tx, old, "zombie")
	if err := fresh.Fence(); err != nil {
		t.Fatal(err)
	}
	recovered := readAll(t, fresh)
	err := checkGeneration(tx, old)
	if err == nil {
		err = tx.Commit(ctx)
	}
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) || pgErr.Code != fencedCode {
		t.Fatalf("late transaction of the old generation = %v, want SQLSTATE %s", err, fencedCode)
	}
	if got := readAll(t, fresh); got.keys[fenceKey] != "before" || got.keys[fenceKey] != recovered.keys[fenceKey] {
		t.Fatalf("state changed after Fence: %+v", got)
	}
}

// TestOldStoreUpdateAfterFenceIsRefused sends a whole Update of the old
// generation after the new one fenced the node: it must be refused as
// ErrFenced, which wraps core.ErrCrashed so the actor is rebuilt, and
// apply nothing.
func TestOldStoreUpdateAfterFenceIsRefused(t *testing.T) {
	old, fresh := fencedPair(t)
	if err := fresh.Fence(); err != nil {
		t.Fatal(err)
	}
	var b core.Batch
	b.Put(fenceKey, []byte("zombie"))
	b.Append([]byte("zombie"))
	err := old.Update(&b)
	if !errors.Is(err, ErrFenced) || !errors.Is(err, core.ErrCrashed) {
		t.Fatalf("old Update = %v, want ErrFenced and ErrCrashed", err)
	}
	if got := readAll(t, fresh); got.keys[fenceKey] != "before" || len(got.journal) != 0 {
		t.Fatalf("fenced update applied: %+v", got)
	}
	b.Reset()
	b.Put(fenceKey, []byte("after"))
	mustUpdate(t, fresh, &b)
	if err := old.Fence(); err != nil { // the old Store recovers in turn
		t.Fatal(err)
	}
	if err := fresh.Update(&b); !errors.Is(err, ErrFenced) {
		t.Fatalf("Update after another Fence = %v, want ErrFenced", err)
	}
}

// TestFenceWaitsForCheckedTransaction holds a transaction of the old
// generation that has passed its generation check: Fence must wait until it
// ends, so its write is durable before Fence returns and Load sees it.
func TestFenceWaitsForCheckedTransaction(t *testing.T) {
	ctx := context.Background()
	old, fresh := fencedPair(t)
	tx := heldTx(t)
	if err := checkGeneration(tx, old); err != nil {
		t.Fatal(err)
	}
	putValue(t, tx, old, "committed first")
	done := make(chan error, 1)
	go func() { done <- fresh.Fence() }()
	waitForLockWait(t, fresh.pool, fresh.namespace)
	select {
	case err := <-done:
		t.Fatalf("Fence returned (%v) while a checked transaction was open", err)
	default:
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if got := readAll(t, fresh); got.keys[fenceKey] != "committed first" {
		t.Fatalf("Load after Fence = %+v, want the committed write", got)
	}
}

// TestFenceAfterAbandonedUpdate is the runtime's failure: an Update whose
// client gives up while the server still runs it. After Fence returns, the
// abandoned transaction has ended, so the state Load returns is final.
func TestFenceAfterAbandonedUpdate(t *testing.T) {
	ctx := context.Background()
	ns := nextNamespace()
	setup := New(newPool(t), ns, core.NodeSwitch)
	var b core.Batch
	b.Put(fenceKey, []byte("before"))
	mustUpdate(t, setup, &b)

	locker, err := newPool(t).Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = locker.Rollback(ctx) }()
	if _, err := locker.Exec(ctx, `SELECT 1 FROM storage_kv WHERE namespace = $1 FOR UPDATE`, ns); err != nil {
		t.Fatal(err)
	}
	// The abandoned statement is recognised by its session's name, as other
	// packages' tests may run updates in the same database at the same time.
	const abandonedApp = "switchyard-fence-abandoned"
	oldPool := newPool(t, func(c *pgxpool.Config) { c.ConnConfig.RuntimeParams["application_name"] = abandonedApp })
	old := New(oldPool, ns, core.NodeSwitch, WithUpdateTimeout(200*time.Millisecond))
	if err := old.Fence(); err != nil {
		t.Fatal(err)
	}
	b.Reset()
	b.Put(fenceKey, []byte("abandoned"))
	if err := old.Update(&b); err == nil {
		t.Fatal("Update under a row lock succeeded")
	}
	fresh := New(newPool(t), ns, core.NodeSwitch)
	done := make(chan error, 1)
	go func() { done <- fresh.Fence() }()
	_ = locker.Rollback(ctx)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	recovered := readAll(t, fresh)
	var running int
	if err := fresh.pool.QueryRow(ctx, `SELECT count(*) FROM pg_stat_activity
		WHERE query LIKE 'WITH deleted AS%' AND state <> 'idle' AND application_name = $1`, abandonedApp).
		Scan(&running); err != nil {
		t.Fatal(err)
	}
	if running != 0 {
		t.Fatalf("%d update statements still running after Fence", running)
	}
	if got := readAll(t, fresh); got.keys[fenceKey] != recovered.keys[fenceKey] {
		t.Fatalf("state changed after Fence: %q, then %q", recovered.keys[fenceKey], got.keys[fenceKey])
	}
}

// waitForLockWait polls until a session is waiting for a lock on a
// storage_node row, which is Fence waiting for the held transaction.
func waitForLockWait(t *testing.T, pool *pgxpool.Pool, ns int64) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		var n int
		err := pool.QueryRow(context.Background(), `SELECT count(*) FROM pg_stat_activity
			WHERE wait_event_type = 'Lock' AND query LIKE 'INSERT INTO storage_node%'`).Scan(&n)
		if err != nil {
			t.Fatal(err)
		}
		if n > 0 {
			return
		}
	}
	t.Fatalf("Fence of namespace %d never waited for the held transaction", ns)
}
