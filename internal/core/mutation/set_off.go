//go:build !mutation

package mutation

// Enabled reports whether this binary was built with the mutation tag.
const Enabled = false

// Set is empty in normal builds. Has returns the constant false, so every
// mutation hook is dead code that the compiler removes.
type Set struct{}

// Has always reports false in normal builds.
func (Set) Has(ID) bool { return false }

// Bits returns 0 in normal builds.
func (Set) Bits() uint64 { return 0 }

// New returns the empty Set, or ErrDisabled if any ID is given.
func New(ids ...ID) (Set, error) {
	if len(ids) > 0 {
		return Set{}, ErrDisabled
	}
	return Set{}, nil
}
