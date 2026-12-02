package sim

import "math/bits"

// PPM is a probability or ratio in parts per million. Probabilities in the
// simulator are integers so that no floating-point arithmetic is involved.
type PPM uint32

// Million is one in PPM, the certain event.
const Million PPM = 1_000_000

// SplitMix64 is the SplitMix64 generator by Sebastiano Vigna. The simulator
// uses it only to expand seeds into xoshiro256** states, as recommended by
// the xoshiro authors.
type SplitMix64 struct{ x uint64 }

// NewSplitMix64 returns a SplitMix64 generator with the given state.
func NewSplitMix64(seed uint64) SplitMix64 { return SplitMix64{x: seed} }

// SplitMix64 constants from the reference implementation.
const (
	splitMixGamma  = 0x9e3779b97f4a7c15
	splitMixMul1   = 0xbf58476d1ce4e5b9
	splitMixMul2   = 0x94d049bb133111eb
	splitMixShift1 = 30
	splitMixShift2 = 27
	splitMixShift3 = 31
)

// Uint64 returns the next output.
func (s *SplitMix64) Uint64() uint64 {
	s.x += splitMixGamma
	z := s.x
	z = (z ^ (z >> splitMixShift1)) * splitMixMul1
	z = (z ^ (z >> splitMixShift2)) * splitMixMul2
	return z ^ (z >> splitMixShift3)
}

// Rand is the xoshiro256** generator by David Blackman and Sebastiano Vigna.
// It implements core.Rand. The zero value is not usable; call NewRand.
type Rand struct{ s [4]uint64 }

// xoshiro256** constants from the reference implementation.
const (
	xoshiroMul1   = 5
	xoshiroRot1   = 7
	xoshiroMul2   = 9
	xoshiroShift  = 17
	xoshiroRot2   = 45
	xoshiroLanes  = 4
	ppmRangeLimit = uint64(Million)
)

// NewRand returns a generator whose state is the first four outputs of
// SplitMix64 seeded with seed. The state is never all zero.
func NewRand(seed uint64) *Rand {
	r := &Rand{}
	r.Seed(seed)
	return r
}

// Seed resets the generator as NewRand does.
func (r *Rand) Seed(seed uint64) {
	sm := NewSplitMix64(seed)
	for i := range xoshiroLanes {
		r.s[i] = sm.Uint64()
	}
}

// SetState sets the raw state. It exists for known-answer tests against the
// reference implementation.
func (r *Rand) SetState(s0, s1, s2, s3 uint64) { r.s = [4]uint64{s0, s1, s2, s3} }

// Uint64 returns the next 64 uniformly distributed bits.
func (r *Rand) Uint64() uint64 {
	s := &r.s
	result := bits.RotateLeft64(s[1]*xoshiroMul1, xoshiroRot1) * xoshiroMul2
	t := s[1] << xoshiroShift
	s[2] ^= s[0]
	s[3] ^= s[1]
	s[1] ^= s[2]
	s[0] ^= s[3]
	s[2] ^= t
	s[3] = bits.RotateLeft64(s[3], xoshiroRot2)
	return result
}

// Below returns a uniform value in [0, n). It returns 0 when n is 0. It uses
// Lemire's multiply-and-reject method, so there is no modulo bias.
func (r *Rand) Below(n uint64) uint64 {
	if n == 0 {
		return 0
	}
	hi, lo := bits.Mul64(r.Uint64(), n)
	if lo < n {
		threshold := -n % n
		for lo < threshold {
			hi, lo = bits.Mul64(r.Uint64(), n)
		}
	}
	return hi
}

// Range returns a uniform value in [lo, hi]. It returns lo when hi < lo.
func (r *Rand) Range(lo, hi int64) int64 {
	if hi <= lo {
		return lo
	}
	span := uint64(hi - lo)
	if span == ^uint64(0) {
		return lo + int64(r.Uint64())
	}
	return lo + int64(r.Below(span+1))
}

// Chance returns true with probability p parts per million. It draws one
// value even when p is 0 or certain, so the number of draws never depends on
// p and changing a probability does not shift later draws.
func (r *Rand) Chance(p PPM) bool {
	return r.Below(ppmRangeLimit) < uint64(p)
}

// PPMRange returns a uniform PPM in [lo, hi].
func (r *Rand) PPMRange(lo, hi PPM) PPM {
	return PPM(r.Range(int64(lo), int64(hi)))
}
