package storagetest

import (
	"math"
	"math/rand/v2"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/memstore"
)

// referenceSeed fixes the generated workload so every run checks the same
// batches.
const referenceSeed = 20261202

// referenceIDs is the key universe of the generated workload. It is small
// so that overwrites and deletes of existing keys are common, and it covers
// both ends of the uint64 range.
var referenceIDs = []uint64{0, 1, 2, 3, 255, 256, 1 << 40, math.MaxInt64, 1 << 63, math.MaxUint64}

// testMatchesReference applies the same generated batches to the backend
// and to memstore, pruning and reopening the backend along the way, and
// requires Load and Journal output to be identical. The state hash in docs/TRACE_FORMAT.md
// is computed from exactly this output.
func testMatchesReference(t *testing.T, b Backend) {
	const batches = 120
	rng := rand.New(rand.NewPCG(referenceSeed, 0)) //nolint:gosec // a reproducible workload, not a secret
	s := b.Fresh(t)
	ref := memstore.New()
	var batch core.Batch
	for i := 0; i < batches; i++ {
		batch.Reset()
		fillRandom(rng, &batch)
		update(t, s, &batch)
		update(t, ref, &batch)
		if i%17 == 16 {
			prune(t, s)
		}
		if i%30 == 29 {
			s = b.Reopen(t, s)
		}
	}
	assertKV(t, load(t, s), load(t, ref))
	assertJournal(t, journal(t, s), journal(t, ref))
}

// fillRandom adds up to 15 random operations to batch.
func fillRandom(rng *rand.Rand, batch *core.Batch) {
	const maxOps, maxValue = 16, 80
	for n := rng.IntN(maxOps); n > 0; n-- {
		v := make([]byte, rng.IntN(maxValue))
		for i := range v {
			v[i] = byte(rng.Uint32())
		}
		k := core.Key{
			Space: allSpaces[rng.IntN(len(allSpaces))],
			ID:    referenceIDs[rng.IntN(len(referenceIDs))],
		}
		switch rng.IntN(4) {
		case 0:
			batch.Delete(k)
		case 1:
			batch.Append(v)
		default:
			batch.Put(k, v)
		}
	}
}
