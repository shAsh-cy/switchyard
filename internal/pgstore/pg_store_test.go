//go:build pg

package pgstore

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/storagetest"
)

func TestConformance(t *testing.T) {
	storagetest.Run(t, backend{pool: newPool(t), node: core.NodeSwitch})
}

func TestNamespaceAndNodeIsolation(t *testing.T) {
	pool := newPool(t)
	ns1, ns2 := nextNamespace(), nextNamespace()
	stores := []*Store{
		New(pool, ns1, core.FirstBank),
		New(pool, ns2, core.FirstBank),
		New(pool, ns1, core.FirstBank+1),
	}
	key := core.Key{Space: core.SpaceAccount, ID: 1}
	var b core.Batch
	for i, s := range stores {
		b.Reset()
		b.Put(key, []byte{byte(i)})
		b.Put(core.Key{Space: core.SpaceTxn, ID: uint64(i)}, []byte("only here"))
		b.Append([]byte{byte(i)})
		mustUpdate(t, s, &b)
	}
	b.Reset()
	b.Delete(key)
	mustUpdate(t, stores[0], &b)
	for i := 1; i < len(stores); i++ {
		snap := readAll(t, stores[i])
		want := map[core.Key]string{key: string([]byte{byte(i)}), {Space: core.SpaceTxn, ID: uint64(i)}: "only here"}
		if fmt.Sprint(snap.keys) != fmt.Sprint(want) || len(snap.journal) != 1 || snap.journal[0] != string([]byte{byte(i)}) {
			t.Fatalf("store %d sees %+v, want keys %+v and its own record", i, snap, want)
		}
	}
	if snap := readAll(t, stores[0]); len(snap.keys) != 1 || len(snap.journal) != 1 {
		t.Fatalf("store 0 sees %+v", snap)
	}
}

func TestConcurrentNodes(t *testing.T) {
	const updates = 30
	pool := newPool(t)
	ns := nextNamespace()
	var wg sync.WaitGroup
	errs := make(chan error, core.MaxNodes)
	for n := range core.MaxNodes {
		wg.Add(1)
		go func() {
			defer wg.Done()
			s := New(pool, ns, core.NodeID(n))
			var b core.Batch
			for i := range updates {
				b.Reset()
				b.Put(core.Key{Space: core.SpaceTxn, ID: uint64(i)}, []byte{byte(n), byte(i)})
				b.Append([]byte{byte(n), byte(i)})
				if err := s.Update(&b); err != nil {
					errs <- fmt.Errorf("node %d update %d: %w", n, i, err)
					return
				}
			}
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatal(err)
	}
	for n := range core.MaxNodes {
		snap := readAll(t, New(pool, ns, core.NodeID(n)))
		if len(snap.keys) != updates || len(snap.journal) != updates {
			t.Fatalf("node %d: %d keys, %d records", n, len(snap.keys), len(snap.journal))
		}
		for i, rec := range snap.journal {
			if rec != string([]byte{byte(n), byte(i)}) {
				t.Fatalf("node %d record %d = %x", n, i+1, rec)
			}
		}
	}
}

// TestUpdateIsOneRoundTrip counts the client's write flights on the socket:
// every Update on an open connection, whatever its size, must be exactly
// one. Fence, which a recovering actor runs once before Load, is one more.
func TestUpdateIsOneRoundTrip(t *testing.T) {
	var m meter
	pool := meteredPool(t, &m)
	// Open the pool's only connection first: its handshake is not part of
	// any Update.
	if err := pool.Ping(context.Background()); err != nil {
		t.Fatal(err)
	}
	s := New(pool, nextNamespace(), core.NodePSP)
	before := m.count()
	if err := s.Fence(); err != nil {
		t.Fatal(err)
	}
	if got := m.count() - before; got != 1 {
		t.Fatalf("Fence took %d round trips, want 1", got)
	}
	var b core.Batch
	for i := range 20 {
		b.Reset()
		for j := range i * 10 {
			b.Put(core.Key{Space: core.SpaceIdem, ID: uint64(j)}, []byte("value"))
			if j%3 == 0 {
				b.Delete(core.Key{Space: core.SpaceIdem, ID: uint64(j)})
			}
		}
		b.Append([]byte("record"))
		before := m.count()
		mustUpdate(t, s, &b)
		if got := m.count() - before; got != 1 {
			t.Fatalf("update %d with %d ops took %d round trips, want 1", i, b.Len(), got)
		}
	}
}

func TestLostConnectionIsCrash(t *testing.T) {
	t.Run("AfterWrite", func(t *testing.T) { testLostConnection(t, faultCloseAfterWrite) })
	t.Run("MidWrite", func(t *testing.T) { testLostConnection(t, faultCloseMidWrite) })
}

// TestPagingBoundaries reads stores whose sizes sit on and just past the
// page size, so Load and Journal cross pages and meet an empty last page.
func TestPagingBoundaries(t *testing.T) {
	pool := newPool(t)
	for _, n := range []int{pageRows - 1, pageRows, 2*pageRows + 1} {
		s := New(pool, nextNamespace(), core.NodeSwitch)
		var b core.Batch
		for i := range n {
			id := uint64(n-i) << 53 // spread up past 2^63 without overflow, written in descending order
			b.Put(core.Key{Space: core.SpaceInbox, ID: id}, []byte(fmt.Sprint(i)))
			b.Append([]byte(fmt.Sprint(i)))
		}
		mustUpdate(t, s, &b)
		var prev core.Key
		keys := 0
		if err := s.Load(func(k core.Key, _ []byte) error {
			if keys > 0 && !prev.Less(k) {
				t.Fatalf("n=%d: key %+v after %+v", n, k, prev)
			}
			prev = k
			keys++
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		var want uint64 = 1
		if err := s.Journal(func(seq uint64, rec []byte) error {
			if seq != want || string(rec) != fmt.Sprint(seq-1) {
				t.Fatalf("n=%d: record %d = %q at position %d", n, seq, rec, want)
			}
			want++
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		if keys != n || want != uint64(n)+1 {
			t.Fatalf("n=%d: read %d keys and %d records", n, keys, want-1)
		}
	}
}

func testLostConnection(t *testing.T, f fault) {
	var m meter
	ns := nextNamespace()
	s := New(meteredPool(t, &m), ns, core.FirstBank)
	var b core.Batch
	b.Put(core.Key{Space: core.SpaceAccount, ID: 1}, []byte("before"))
	b.Append([]byte("r1"))
	mustUpdate(t, s, &b)
	before := readAll(t, s)

	b.Reset()
	b.Put(core.Key{Space: core.SpaceAccount, ID: 1}, []byte("after"))
	b.Put(core.Key{Space: core.SpaceAccount, ID: 2}, []byte("new"))
	b.Append([]byte("r2"))
	m.arm(f)
	err := s.Update(&b)
	if !errors.Is(err, core.ErrCrashed) {
		t.Fatalf("Update with lost connection = %v, want ErrCrashed", err)
	}

	// The lost transaction may still be running on the server. Recovery
	// fences before it reads (ADR 0015), so the write either lands before
	// the read or never.
	r := New(newPool(t), ns, core.FirstBank)
	if err := r.Fence(); err != nil {
		t.Fatal(err)
	}
	got := readAll(t, r)
	applied := len(got.journal) == 2
	t.Logf("fault %d: batch applied = %v", f, applied)
	switch {
	case !applied && fmt.Sprint(got) == fmt.Sprint(before):
	case applied && got.keys[core.Key{Space: core.SpaceAccount, ID: 1}] == "after" &&
		got.keys[core.Key{Space: core.SpaceAccount, ID: 2}] == "new" && got.journal[1] == "r2":
	default:
		t.Fatalf("partial batch after crash: %+v", got)
	}
	b.Reset()
	b.Append([]byte("next"))
	mustUpdate(t, r, &b)
	if j := readAll(t, r).journal; j[len(j)-1] != "next" || len(j) != len(got.journal)+1 {
		t.Fatalf("journal after recovery = %q", j)
	}
}

// TestStatementTimeoutIsKnownFailure blocks an Update on a row lock until
// the server's statement timeout cancels it: the outcome is known (not
// applied), so the error must not be ErrCrashed.
func TestStatementTimeoutIsKnownFailure(t *testing.T) {
	ctx := context.Background()
	ns := nextNamespace()
	setup := New(newPool(t), ns, core.NodeSwitch)
	key := core.Key{Space: core.SpaceTxn, ID: 5}
	var b core.Batch
	b.Put(key, []byte("old"))
	mustUpdate(t, setup, &b)

	locker := newPool(t)
	tx, err := locker.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `SELECT 1 FROM storage_kv WHERE namespace = $1 AND node = $2 FOR UPDATE`,
		ns, int16(core.NodeSwitch)); err != nil {
		t.Fatal(err)
	}

	short := newPool(t, func(cfg *pgxpool.Config) { cfg.ConnConfig.RuntimeParams["statement_timeout"] = "200ms" })
	s := New(short, ns, core.NodeSwitch)
	b.Reset()
	b.Put(key, []byte("new"))
	b.Append([]byte("never"))
	err = s.Update(&b)
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) || pgErr.Code != "57014" || errors.Is(err, core.ErrCrashed) {
		t.Fatalf("Update under lock = %v, want a query_canceled error that is not ErrCrashed", err)
	}
	_ = tx.Rollback(ctx)
	if snap := readAll(t, setup); snap.keys[key] != "old" || len(snap.journal) != 0 {
		t.Fatalf("cancelled update was applied: %+v", snap)
	}
}

func TestClosedPoolIsKnownFailure(t *testing.T) {
	pool := newPool(t)
	s := New(pool, nextNamespace(), core.NodeSwitch)
	pool.Close()
	var b core.Batch
	b.Append([]byte("x"))
	if err := s.Update(&b); err == nil || errors.Is(err, core.ErrCrashed) {
		t.Fatalf("Update on closed pool = %v, want an error that is not ErrCrashed", err)
	}
}
