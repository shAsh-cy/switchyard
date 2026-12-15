package sim

import (
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/mutation"
)

// TestWALPruneCompactsTheLog checks that Prune shrinks the log to the live
// keys and the journal, that recovery from the compacted log gives the same
// state, and that a late write held before Prune still lands after it.
func TestWALPruneCompactsTheLog(t *testing.T) {
	s := newWALStore(nil, mutation.Set{}, nil)
	var b core.Batch
	for i := range uint64(50) {
		b.Reset()
		b.Put(key(i), make([]byte, 100))
		b.Append([]byte{byte(i)})
		if err := s.Update(&b); err != nil {
			t.Fatal(err)
		}
		b.Reset()
		b.Delete(key(i))
		if err := s.Update(&b); err != nil {
			t.Fatal(err)
		}
	}
	b.Reset()
	b.Put(key(7), []byte("live"))
	s.faults = &scriptedFaults{next: []walFault{{}, {mode: crashLate}}}
	if err := s.Update(&b); err != nil {
		t.Fatal(err)
	}
	b.Reset()
	b.Put(key(8), []byte("late"))
	if err := s.Update(&b); err == nil {
		t.Fatal("the late write did not report a crash")
	}
	s.dead = false
	want := snap(t, s)
	before := len(s.log)
	if err := s.Prune(); err != nil {
		t.Fatal(err)
	}
	if want := walHeaderSize + walOpHeader*(1+50) + len("live") + 50; len(s.log) != want || len(s.log) >= before {
		t.Fatalf("log is %d bytes after Prune, want %d (was %d)", len(s.log), want, before)
	}
	if got := snap(t, s); !equalSnap(got, want) {
		t.Fatalf("Prune changed the state: %+v, want %+v", got, want)
	}
	if landed, err := s.land(); !landed || err != nil {
		t.Fatalf("late write after Prune: landed %v, %v", landed, err)
	}
	if err := s.recover(); err != nil {
		t.Fatal(err)
	}
	if got := snap(t, s); got.keys[key(8)] != "late" || len(got.keys) != 2 || len(got.journal) != 50 {
		t.Fatalf("after recovery from the compacted log: %+v", got)
	}
}

// TestWALPruneWaitsForDeadSpace checks that Prune leaves a log alone while
// most of it is live, and compacts it once deleted values reach the size
// of the live ones.
func TestWALPruneWaitsForDeadSpace(t *testing.T) {
	s := newWALStore(nil, mutation.Set{}, nil)
	var b core.Batch
	for i := range uint64(10) {
		b.Reset()
		b.Put(key(i), make([]byte, 100))
		if err := s.Update(&b); err != nil {
			t.Fatal(err)
		}
	}
	shrank := false
	del := func(i uint64) {
		t.Helper()
		b.Reset()
		b.Delete(key(i))
		if err := s.Update(&b); err != nil {
			t.Fatal(err)
		}
		before := len(s.log)
		if err := s.Prune(); err != nil {
			t.Fatal(err)
		}
		shrank = shrank || len(s.log) < before
		if len(s.log) >= pruneSlack*s.liveSize() {
			t.Fatalf("log is %d bytes after Prune, %d live", len(s.log), s.liveSize())
		}
	}
	del(0)
	if shrank {
		t.Fatal("Prune rewrote a log that is mostly live")
	}
	for i := uint64(1); i < 8; i++ {
		del(i)
	}
	if !shrank {
		t.Fatal("Prune never compacted the log")
	}
	if got := snap(t, s); len(got.keys) != 2 {
		t.Fatalf("state after Prune: %+v", got)
	}
}

func equalSnap(a, b snapshot) bool {
	if len(a.keys) != len(b.keys) || len(a.journal) != len(b.journal) {
		return false
	}
	for k, v := range a.keys {
		if b.keys[k] != v {
			return false
		}
	}
	for i := range a.journal {
		if a.journal[i] != b.journal[i] {
			return false
		}
	}
	return true
}

// TestWALPruneRefusesADeadStore checks that a store that crashed prunes
// nothing.
func TestWALPruneRefusesADeadStore(t *testing.T) {
	s := newWALStore(nil, mutation.Set{}, nil)
	s.dead = true
	if err := s.Prune(); err != core.ErrCrashed {
		t.Fatalf("Prune on a crashed store = %v, want ErrCrashed", err)
	}
}
