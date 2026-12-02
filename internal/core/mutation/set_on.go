//go:build mutation

package mutation

// Enabled reports whether this binary was built with the mutation tag.
const Enabled = true

// Set is a bitset of enabled mutations.
type Set struct{ bits uint64 }

// Has reports whether mutation id is enabled.
func (s Set) Has(id ID) bool { return s.bits&(1<<id) != 0 }

// Bits returns the raw bitset, as recorded in trace headers.
func (s Set) Bits() uint64 { return s.bits }

// New returns a Set with the given mutations enabled.
func New(ids ...ID) (Set, error) {
	var s Set
	for _, id := range ids {
		if id < 1 || id > Count {
			return Set{}, ErrUnknown
		}
		s.bits |= 1 << id
	}
	return s, nil
}
