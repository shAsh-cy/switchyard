// Package ordered provides deterministic iteration over Go maps. Ranging over
// a map directly is forbidden in internal/core and internal/sim because its
// order is randomised; use Keys instead.
package ordered

import (
	"cmp"
	"slices"
)

// Keys returns the keys of m in ascending order. It allocates, so it belongs
// on recovery and audit paths, not on the per-event hot path.
func Keys[K cmp.Ordered, V any](m map[K]V) []K {
	keys := make([]K, 0, len(m))
	for k := range m { //detlint:allow maprange keys are sorted before use
		keys = append(keys, k)
	}
	slices.Sort(keys)
	return keys
}
