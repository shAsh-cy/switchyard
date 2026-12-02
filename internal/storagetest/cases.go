package storagetest

import (
	"bytes"
	"errors"
	"math"
	"slices"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// allSpaces lists every key space defined by core.
var allSpaces = []core.Space{
	core.SpaceMeta, core.SpaceAccount, core.SpaceTxn,
	core.SpaceInbox, core.SpaceOutbox, core.SpaceIdem,
}

// errVisit is returned by visitors to check that Load and Journal pass the
// visitor's error through unchanged.
var errVisit = errors.New("storagetest: visitor stop")

func testEmptyBatch(t *testing.T, b Backend) {
	s := b.Fresh(t)
	var batch core.Batch
	update(t, s, &batch)
	batch.Put(core.Key{Space: core.SpaceMeta, ID: 1}, []byte("x"))
	batch.Append([]byte("j"))
	update(t, s, &batch)
	batch.Reset()
	update(t, s, &batch)
	assertKV(t, load(t, s), []kv{{core.Key{Space: core.SpaceMeta, ID: 1}, []byte("x")}})
	assertJournal(t, journal(t, s), [][]byte{[]byte("j")})
}

func testDeleteMissing(t *testing.T, b Backend) {
	s := b.Fresh(t)
	var batch core.Batch
	batch.Delete(core.Key{Space: core.SpaceTxn, ID: 7})
	update(t, s, &batch)
	batch.Reset()
	batch.Put(core.Key{Space: core.SpaceTxn, ID: 8}, []byte("t8"))
	batch.Delete(core.Key{Space: core.SpaceTxn, ID: 7})
	batch.Delete(core.Key{Space: core.SpaceAccount, ID: 8})
	update(t, s, &batch)
	assertKV(t, load(t, s), []kv{{core.Key{Space: core.SpaceTxn, ID: 8}, []byte("t8")}})
}

func testOverwrite(t *testing.T, b Backend) {
	s := b.Fresh(t)
	k := core.Key{Space: core.SpaceAccount, ID: 42}
	var batch core.Batch
	batch.Put(k, []byte("first"))
	update(t, s, &batch)
	batch.Reset()
	batch.Put(k, []byte("second, longer than the first"))
	update(t, s, &batch)
	batch.Reset()
	batch.Put(k, []byte("3"))
	update(t, s, &batch)
	assertKV(t, load(t, s), []kv{{k, []byte("3")}})
}

// testOpOrderWithinBatch checks that operations on the same key inside one
// batch take effect in order, so the last one wins.
func testOpOrderWithinBatch(t *testing.T, b Backend) {
	s := b.Fresh(t)
	k1 := core.Key{Space: core.SpaceTxn, ID: 1}
	k2 := core.Key{Space: core.SpaceTxn, ID: 2}
	k3 := core.Key{Space: core.SpaceTxn, ID: 3}
	var batch core.Batch
	batch.Put(k3, []byte("old3"))
	update(t, s, &batch)
	batch.Reset()
	batch.Put(k1, []byte("a"))
	batch.Put(k1, []byte("b"))
	batch.Put(k2, []byte("gone"))
	batch.Delete(k2)
	batch.Delete(k3)
	batch.Put(k3, []byte("new3"))
	update(t, s, &batch)
	assertKV(t, load(t, s), []kv{{k1, []byte("b")}, {k3, []byte("new3")}})
}

func testEmptyValues(t *testing.T, b Backend) {
	s := b.Fresh(t)
	k := core.Key{Space: core.SpaceIdem, ID: 5}
	var batch core.Batch
	batch.Put(k, nil)
	batch.Append(nil)
	update(t, s, &batch)
	batch.Reset()
	batch.Put(core.Key{Space: core.SpaceIdem, ID: 6}, []byte{})
	batch.Append([]byte{})
	batch.Append([]byte("after"))
	update(t, s, &batch)
	r := b.Reopen(t, s)
	assertKV(t, load(t, r), []kv{{k, []byte{}}, {core.Key{Space: core.SpaceIdem, ID: 6}, []byte{}}})
	assertJournal(t, journal(t, r), [][]byte{{}, {}, []byte("after")})
}

func testLargeValues(t *testing.T, b Backend) {
	const mib = 1 << 20
	s := b.Fresh(t)
	big := pattern(mib, 3)
	rec := pattern(mib, 5)
	var batch core.Batch
	batch.Put(core.Key{Space: core.SpaceTxn, ID: 1}, big)
	batch.Append(rec)
	update(t, s, &batch)
	r := b.Reopen(t, s)
	assertKV(t, load(t, r), []kv{{core.Key{Space: core.SpaceTxn, ID: 1}, big}})
	assertJournal(t, journal(t, r), [][]byte{rec})
}

// pattern returns n bytes that differ from position to position, so a
// truncated, shifted, or re-encoded value does not compare equal.
func pattern(n int, step byte) []byte {
	out := make([]byte, n)
	var c byte
	for i := range out {
		out[i] = c
		c += step
	}
	return out
}

func testManyKeysAllSpaces(t *testing.T, b Backend) {
	const perSpace = 300
	s := b.Fresh(t)
	var want []kv
	var batch core.Batch
	for _, sp := range slices.Backward(allSpaces) {
		for i := perSpace - 1; i >= 0; i-- {
			k := core.Key{Space: sp, ID: uint64(i) * 7919}
			v := []byte{byte(sp), byte(i), byte(i >> 8)}
			batch.Put(k, v)
			if i%5 == 0 {
				continue
			}
			want = append(want, kv{k, v})
		}
		update(t, s, &batch)
		batch.Reset()
	}
	for _, sp := range allSpaces {
		for i := 0; i < perSpace; i += 5 {
			batch.Delete(core.Key{Space: sp, ID: uint64(i) * 7919})
		}
	}
	update(t, s, &batch)
	slices.SortFunc(want, func(a, b kv) int { return cmpKey(a.k, b.k) })
	assertKV(t, load(t, b.Reopen(t, s)), want)
}

func cmpKey(a, b core.Key) int {
	switch {
	case a.Less(b):
		return -1
	case b.Less(a):
		return 1
	default:
		return 0
	}
}

// testOrderingFullIDRange checks unsigned ordering of IDs, including IDs at
// and above 2^63 that a signed column would sort first.
func testOrderingFullIDRange(t *testing.T, b Backend) {
	ids := []uint64{math.MaxUint64, 1 << 63, 0, math.MaxInt64, 1, (1 << 63) + 1, 1 << 32}
	s := b.Fresh(t)
	var batch core.Batch
	for _, sp := range []core.Space{core.SpaceOutbox, core.SpaceMeta} {
		for _, id := range ids {
			batch.Put(core.Key{Space: sp, ID: id}, []byte{byte(sp), byte(id >> 56), byte(id)})
		}
	}
	update(t, s, &batch)
	sorted := slices.Clone(ids)
	slices.Sort(sorted)
	var want []kv
	for _, sp := range []core.Space{core.SpaceMeta, core.SpaceOutbox} {
		for _, id := range sorted {
			want = append(want, kv{core.Key{Space: sp, ID: id}, []byte{byte(sp), byte(id >> 56), byte(id)}})
		}
	}
	assertKV(t, load(t, s), want)
	assertKV(t, load(t, b.Reopen(t, s)), want)
}

func testLoadVisitorError(t *testing.T, b Backend) {
	s := b.Fresh(t)
	var batch core.Batch
	for i := uint64(1); i <= 5; i++ {
		batch.Put(core.Key{Space: core.SpaceAccount, ID: i}, []byte("v"))
	}
	update(t, s, &batch)
	calls := 0
	err := s.Load(func(core.Key, []byte) error {
		calls++
		if calls == 2 {
			return errVisit
		}
		return nil
	})
	if err != errVisit { // identity: the error must not be wrapped
		t.Fatalf("Load returned %v, want the visitor's error unchanged", err)
	}
	if calls != 2 {
		t.Fatalf("visitor called %d times after it failed on call 2", calls)
	}
}

func testJournalVisitorError(t *testing.T, b Backend) {
	s := b.Fresh(t)
	var batch core.Batch
	for i := 0; i < 5; i++ {
		batch.Append([]byte("r"))
	}
	update(t, s, &batch)
	calls := 0
	err := s.Journal(func(uint64, []byte) error {
		calls++
		if calls == 3 {
			return errVisit
		}
		return nil
	})
	if err != errVisit { // identity: the error must not be wrapped
		t.Fatalf("Journal returned %v, want the visitor's error unchanged", err)
	}
	if calls != 3 {
		t.Fatalf("visitor called %d times after it failed on call 3", calls)
	}
}

// testJournalAcrossReopen appends through several store instances and
// checks that sequence numbers continue without gaps or repeats.
func testJournalAcrossReopen(t *testing.T, b Backend) {
	const batches = 40
	s := b.Fresh(t)
	var want [][]byte
	var batch core.Batch
	for i := 0; i < batches; i++ {
		batch.Reset()
		for j := 0; j < i%4; j++ {
			rec := []byte{byte(i), byte(j)}
			batch.Append(rec)
			want = append(want, rec)
		}
		update(t, s, &batch)
		if i%10 == 9 {
			s = b.Reopen(t, s)
		}
	}
	assertJournal(t, journal(t, s), want)
	assertJournal(t, journal(t, b.Reopen(t, s)), want)
}

// testBatchBufferReuse checks that a store keeps its own copy of values and
// records when the batch buffer is reused for the next batch.
func testBatchBufferReuse(t *testing.T, b Backend) {
	s := b.Fresh(t)
	var batch core.Batch
	batch.Put(core.Key{Space: core.SpaceMeta, ID: 1}, []byte("aaaa"))
	batch.Append([]byte("rec1"))
	update(t, s, &batch)
	batch.Reset()
	batch.Put(core.Key{Space: core.SpaceMeta, ID: 2}, []byte("bbbb"))
	batch.Append([]byte("rec2"))
	update(t, s, &batch)
	batch.Reset()
	batch.Put(core.Key{Space: core.SpaceMeta, ID: 3}, []byte("cccc"))
	assertKV(t, load(t, s), []kv{
		{core.Key{Space: core.SpaceMeta, ID: 1}, []byte("aaaa")},
		{core.Key{Space: core.SpaceMeta, ID: 2}, []byte("bbbb")},
	})
	assertJournal(t, journal(t, s), [][]byte{[]byte("rec1"), []byte("rec2")})
	if v := batch.Op(0).Value; !bytes.Equal(v, []byte("cccc")) {
		t.Fatalf("store modified the batch buffer: %q", v)
	}
}
