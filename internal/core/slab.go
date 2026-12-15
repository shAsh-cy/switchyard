package core

// slabChunk is the number of values a Slab allocates at once.
const slabChunk = 64

// Slab hands out pointers to zeroed values of T, allocated slabChunk at a
// time, so that an actor that keeps one record per payment allocates once
// per chunk rather than once per payment. Free gives a value back for
// reuse. The zero value is ready to use.
type Slab[T any] struct {
	chunk []T
	free  []*T
}

// New returns a pointer to a zeroed T.
func (s *Slab[T]) New() *T {
	if n := len(s.free); n > 0 {
		p := s.free[n-1]
		s.free = s.free[:n-1]
		var zero T
		*p = zero
		return p
	}
	if len(s.chunk) == 0 {
		s.chunk = make([]T, slabChunk)
	}
	p := &s.chunk[0]
	s.chunk = s.chunk[1:]
	return p
}

// Free gives p back for reuse by a later New. The caller must hold no other
// reference to p.
func (s *Slab[T]) Free(p *T) { s.free = append(s.free, p) }
