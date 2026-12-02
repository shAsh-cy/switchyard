package invariant

import "github.com/shAsh-cy/switchyard/internal/core/ordered"

// Identifiers below denseLimit are stored in a slice indexed by the
// identifier: the simulator allocates transaction ids and client request ids
// densely from 1, so lookups on the hot path are an index operation. Larger,
// sparse identifiers (the sandbox's) fall back to a map.
const (
	denseLimit   = 1 << 20
	initialDense = 1 << 10
)

// table maps uint64 identifiers to values of T.
type table[T any] struct {
	dense  []T
	sparse map[uint64]*T
}

// at returns the entry for id, creating a zero entry if there is none. The
// pointer is valid until the next call to at.
func (t *table[T]) at(id uint64) *T {
	if id < denseLimit {
		if id >= uint64(len(t.dense)) {
			t.grow(int(id) + 1)
		}
		return &t.dense[id]
	}
	if t.sparse == nil {
		t.sparse = make(map[uint64]*T)
	}
	p := t.sparse[id]
	if p == nil {
		p = new(T)
		t.sparse[id] = p
	}
	return p
}

// get returns the entry for id, or nil if at was never called for an id at
// or beyond it. A dense entry that was never written reads as the zero T.
func (t *table[T]) get(id uint64) *T {
	if id < uint64(len(t.dense)) {
		return &t.dense[id]
	}
	if id < denseLimit {
		return nil
	}
	return t.sparse[id]
}

// grow extends the dense slice to at least n entries, doubling so that the
// number of allocations is logarithmic in the largest id.
func (t *table[T]) grow(n int) {
	n = min(max(n, 2*len(t.dense), initialDense), denseLimit)
	grown := make([]T, n)
	copy(grown, t.dense)
	t.dense = grown
}

// reset zeroes every entry and keeps the storage.
func (t *table[T]) reset() {
	clear(t.dense)
	clear(t.sparse)
}

// each visits every entry in ascending id order, including dense entries
// that were never written. It allocates for the sparse part and belongs on
// audit paths only.
func (t *table[T]) each(visit func(id uint64, v *T)) {
	for i := range t.dense {
		visit(uint64(i), &t.dense[i])
	}
	for _, id := range ordered.Keys(t.sparse) {
		visit(id, t.sparse[id])
	}
}
