package pgstore

import (
	"testing"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// benchBatch is a batch shaped like a bank's commit: a few puts, one of
// them overwritten, and two journal records.
func benchBatch() *core.Batch {
	var b core.Batch
	v := make([]byte, 64)
	for i := range 4 {
		b.Put(core.Key{Space: 1, ID: uint64(i)}, v)
	}
	b.Put(core.Key{Space: 1, ID: 0}, v)
	b.Delete(core.Key{Space: 2, ID: 9})
	b.Append(v)
	b.Append(v)
	return &b
}

// BenchmarkEncodeUpdate collapses one batch and encodes updateSQL's
// parameters.
func BenchmarkEncodeUpdate(b *testing.B) {
	batch := benchBatch()
	m := pgtype.NewMap()
	b.ReportAllocs()
	for b.Loop() {
		a := collapse(batch)
		if _, err := a.encode(m, 1, 2); err != nil {
			b.Fatal(err)
		}
	}
}
