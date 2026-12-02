//go:build pg

package pgstore

import (
	"bytes"
	"context"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// BenchmarkUpdate measures the latency of one Update shaped like a protocol
// step: three 100-byte puts and one 200-byte journal record, committed with
// synchronous_commit = on.
func BenchmarkUpdate(b *testing.B) {
	pool := newPool(b)
	if err := pool.Ping(context.Background()); err != nil {
		b.Fatal(err)
	}
	s := New(pool, nextNamespace(), core.FirstBank)
	value := bytes.Repeat([]byte{7}, 100)
	record := bytes.Repeat([]byte{9}, 200)
	var batch core.Batch
	var id uint64
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		id++
		batch.Reset()
		batch.Put(core.Key{Space: core.SpaceTxn, ID: id}, value)
		batch.Put(core.Key{Space: core.SpaceInbox, ID: id}, value)
		batch.Put(core.Key{Space: core.SpaceAccount, ID: id % 64}, value)
		batch.Append(record)
		if err := s.Update(&batch); err != nil {
			b.Fatal(err)
		}
	}
}
