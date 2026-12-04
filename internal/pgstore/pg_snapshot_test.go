//go:build pg

package pgstore

import (
	"context"
	"encoding/binary"
	"errors"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
)

var countKey = core.Key{Space: core.SpaceMeta, ID: 1}

// TestSnapshotIsConsistentUnderWrites reads a node through Snapshots while
// its writer keeps committing batches that append one record and store the
// record count. Journal and Load are separate, paged reads; in one
// snapshot they must agree on every round.
func TestSnapshotIsConsistentUnderWrites(t *testing.T) {
	ctx := context.Background()
	pool := newPool(t)
	ns := nextNamespace()
	writer := New(pool, ns, core.FirstBank)
	stop := make(chan struct{})
	writes := make(chan error, 1)
	go func() { writes <- writeCounts(writer, stop) }()
	for round := range 30 {
		snap, err := BeginSnapshot(ctx, pool)
		if err != nil {
			t.Fatal(err)
		}
		s := snap.Store(ns, core.FirstBank)
		records := readAll(t, s)
		count := uint64(0)
		if v, ok := records.keys[countKey]; ok {
			count = binary.BigEndian.Uint64([]byte(v))
		}
		if err := snap.Close(ctx); err != nil {
			t.Fatal(err)
		}
		if uint64(len(records.journal)) != count {
			t.Fatalf("round %d: snapshot saw %d records but a count of %d", round, len(records.journal), count)
		}
	}
	close(stop)
	if err := <-writes; err != nil {
		t.Fatal(err)
	}
}

// writeCounts appends records in batches of 100, more than a page, until
// stop is closed.
func writeCounts(s *Store, stop <-chan struct{}) error {
	var b core.Batch
	var n uint64
	for {
		select {
		case <-stop:
			return nil
		default:
		}
		b.Reset()
		for range 100 {
			n++
			b.Append(binary.BigEndian.AppendUint64(nil, n))
		}
		b.Put(countKey, binary.BigEndian.AppendUint64(nil, n))
		if err := s.Update(&b); err != nil {
			return err
		}
	}
}

func TestSnapshotStoreIsReadOnly(t *testing.T) {
	ctx := context.Background()
	snap, err := BeginSnapshot(ctx, newPool(t))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = snap.Close(ctx) }()
	var b core.Batch
	b.Append([]byte("x"))
	if err := snap.Store(nextNamespace(), core.FirstBank).Update(&b); !errors.Is(err, ErrReadOnly) {
		t.Fatalf("Update through a snapshot = %v, want ErrReadOnly", err)
	}
}
