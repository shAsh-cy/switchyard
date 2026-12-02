// Package maprange exercises the maprange rule.
package maprange

// Set is a named map type.
type Set map[string]struct{}

// Sum ranges over a map.
func Sum(m map[string]int) int {
	n := 0
	for _, v := range m { // want `detlint\(maprange\): range over a map`
		n += v
	}
	return n
}

// Count ranges over a named map type.
func Count(s Set) int {
	n := 0
	for range s { // want `detlint\(maprange\): range over a map`
		n++
	}
	return n
}

// Generic ranges over a type parameter constrained to maps.
func Generic[M ~map[K]V, K comparable, V any](m M) int {
	n := 0
	for range m { // want `detlint\(maprange\): range over a map`
		n++
	}
	return n
}

// Keys is allowed by a directive.
func Keys(m map[int]bool) []int {
	out := make([]int, 0, len(m))
	for k := range m { //detlint:allow maprange keys are sorted by the caller
		out = append(out, k)
	}
	return out
}

// Slice ranges over a slice, which is fine.
func Slice(xs []int) int {
	n := 0
	for _, x := range xs {
		n += x
	}
	return n
}
