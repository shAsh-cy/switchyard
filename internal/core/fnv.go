package core

// FNV-1a 64 parameters.
const (
	fnvOffset64 uint64 = 14695981039346656037
	// FNVPrime64 is the FNV-1a 64 prime.
	FNVPrime64 uint64 = 1099511628211
)

// FNV1a is an incremental FNV-1a 64 hash that does not allocate. The trace
// header's profile digest and the state hash use it (docs/TRACE_FORMAT.md).
// The zero value is not usable; call NewFNV1a.
type FNV1a struct{ sum uint64 }

// NewFNV1a returns a hash with no input written.
func NewFNV1a() FNV1a { return FNV1a{sum: fnvOffset64} }

// Write adds b to the hash.
func (h *FNV1a) Write(b []byte) {
	for _, c := range b {
		h.sum ^= uint64(c)
		h.sum *= FNVPrime64
	}
}

// Sum64 returns the hash of everything written.
func (h *FNV1a) Sum64() uint64 { return h.sum }

// FNV1a64 returns the FNV-1a 64 hash of b.
func FNV1a64(b []byte) uint64 {
	h := NewFNV1a()
	h.Write(b)
	return h.Sum64()
}
