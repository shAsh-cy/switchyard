package sim

import "testing"

// Vectors produced by compiling the reference C implementations of
// splitmix64.c and xoshiro256starstar.c (prng.di.unimi.it) with gcc and
// printing their first outputs. The SplitMix64 seed-0 value 0xe220a8397b1dcdaf
// also matches the value published with the reference code.
func TestSplitMix64KnownAnswers(t *testing.T) {
	tests := []struct {
		seed uint64
		want []uint64
	}{
		{0, []uint64{0xe220a8397b1dcdaf, 0x6e789e6aa1b965f4, 0x06c45d188009454f, 0xf88bb8a8724c81ec, 0x1b39896a51a8749b}},
		{1, []uint64{0x910a2dec89025cc1, 0xbeeb8da1658eec67, 0xf893a2eefb32555e, 0x71c18690ee42c90b, 0x71bb54d8d101b5b9}},
		{0x0123456789abcdef, []uint64{0x157a3807a48faa9d, 0xd573529b34a1d093, 0x2f90b72e996dccbe, 0xa2d419334c4667ec, 0x01404ce914938008}},
	}
	for _, tc := range tests {
		g := NewSplitMix64(tc.seed)
		for i, w := range tc.want {
			if got := g.Uint64(); got != w {
				t.Fatalf("seed %#x output %d = %#x, want %#x", tc.seed, i, got, w)
			}
		}
	}
}

func TestXoshiroKnownAnswers(t *testing.T) {
	var r Rand
	r.SetState(1, 2, 3, 4)
	raw := []uint64{0x0000000000002d00, 0, 0x000000005a007080, 0x10e0000000009d80, 0x10e0b61ce1009d80, 0x0870021ce143ad00}
	for i, w := range raw {
		if got := r.Uint64(); got != w {
			t.Fatalf("state 1,2,3,4 output %d = %#x, want %#x", i, got, w)
		}
	}
	seeded := []struct {
		seed uint64
		want []uint64
	}{
		{0, []uint64{0x99ec5f36cb75f2b4, 0xbf6e1f784956452a, 0x1a5f849d4933e6e0, 0x6aa594f1262d2d2c, 0xbba5ad4a1f842e59}},
		{1, []uint64{0xb3f2af6d0fc710c5, 0x853b559647364cea, 0x92f89756082a4514, 0x642e1c7bc266a3a7, 0xb27a48e29a233673}},
		{0x0123456789abcdef, []uint64{0xa2c2a42038d4ec3d, 0x05fc25d0738e7b0f, 0x625e7bff938e701e, 0x1ba4ddc6fe2b5726, 0xdf0a2482ac9254cf}},
	}
	for _, tc := range seeded {
		g := NewRand(tc.seed)
		for i, w := range tc.want {
			if got := g.Uint64(); got != w {
				t.Fatalf("seed %#x output %d = %#x, want %#x", tc.seed, i, got, w)
			}
		}
	}
}

func TestBelowBoundsAndCoverage(t *testing.T) {
	r := NewRand(7)
	if r.Below(0) != 0 {
		t.Fatal("Below(0) != 0")
	}
	const n = 7
	var seen [n]int
	for range 70_000 {
		v := r.Below(n)
		if v >= n {
			t.Fatalf("Below(%d) = %d", n, v)
		}
		seen[v]++
	}
	for i, c := range seen {
		// Expected 10,000 each; a 10 percent band is far outside random noise.
		if c < 9_000 || c > 11_000 {
			t.Fatalf("value %d drawn %d times of 70000", i, c)
		}
	}
}

func TestBelowRejectsBiasedRegion(t *testing.T) {
	// With n = 2^63 + 1 almost half the 64-bit products fall in the rejected
	// region; the result must still be in range.
	r := NewRand(3)
	n := uint64(1)<<63 + 1
	for range 1000 {
		if v := r.Below(n); v >= n {
			t.Fatalf("Below = %d", v)
		}
	}
}

func TestRange(t *testing.T) {
	r := NewRand(11)
	if got := r.Range(5, 5); got != 5 {
		t.Fatalf("Range(5,5) = %d", got)
	}
	if got := r.Range(5, 4); got != 5 {
		t.Fatalf("Range(5,4) = %d", got)
	}
	lo, hi := false, false
	for range 10_000 {
		v := r.Range(-3, 3)
		if v < -3 || v > 3 {
			t.Fatalf("Range(-3,3) = %d", v)
		}
		lo = lo || v == -3
		hi = hi || v == 3
	}
	if !lo || !hi {
		t.Fatal("Range never reached an endpoint")
	}
	_ = r.Range(-1<<63, 1<<63-1)
}

func TestChance(t *testing.T) {
	r := NewRand(5)
	for range 1000 {
		if r.Chance(0) {
			t.Fatal("Chance(0) was true")
		}
		if !r.Chance(Million) {
			t.Fatal("Chance(Million) was false")
		}
	}
	hits := 0
	for range 100_000 {
		if r.Chance(250_000) {
			hits++
		}
	}
	if hits < 24_000 || hits > 26_000 {
		t.Fatalf("Chance(25%%) hit %d of 100000", hits)
	}
}

func TestStreamsIndependent(t *testing.T) {
	a := NewStreams(42)
	b := NewStreams(42)
	// Extra draws on every other stream of b must not change what the
	// workload stream yields.
	for range 100 {
		b.Network.Uint64()
		b.NodeFaults.Uint64()
		b.Storage.Uint64()
		b.Clocks.Uint64()
		b.Swarm.Uint64()
		b.Actors[1].Uint64()
	}
	for i := range 1000 {
		if a.Workload.Uint64() != b.Workload.Uint64() {
			t.Fatalf("workload stream shifted at draw %d", i)
		}
	}
	if a.Actors[2].Uint64() != b.Actors[2].Uint64() {
		t.Fatal("actor stream 2 shifted by draws on actor stream 1")
	}
}

func TestStreamsDistinct(t *testing.T) {
	s := NewStreams(1)
	first := map[uint64]bool{}
	all := []*Rand{&s.Network, &s.NodeFaults, &s.Storage, &s.Clocks, &s.Workload, &s.Swarm}
	for i := range s.Actors {
		all = append(all, &s.Actors[i])
	}
	for _, r := range all {
		v := r.Uint64()
		if first[v] {
			t.Fatalf("two streams start with %#x", v)
		}
		first[v] = true
	}
	if NewStreams(1).Network.Uint64() == NewStreams(2).Network.Uint64() {
		t.Fatal("seeds 1 and 2 give the same network stream")
	}
}

// NewRand returns a generator seeded with seed.
func NewRand(seed uint64) *Rand {
	r := &Rand{}
	r.Seed(seed)
	return r
}
