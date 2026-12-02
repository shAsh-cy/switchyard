package sim

import (
	"errors"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/mutation"
	"github.com/shAsh-cy/switchyard/internal/storagetest"
)

type walBackend struct{ mut mutation.Set }

func (b walBackend) Fresh(*testing.T) core.Storage { return newWALStore(nil, b.mut, nil) }

// Reopen copies the durable log into a new store and recovers from it, as a
// restarted process would.
func (b walBackend) Reopen(t *testing.T, s core.Storage) core.Storage {
	t.Helper()
	old := s.(*walStore)
	r := newWALStore(nil, b.mut, nil)
	r.log = append([]byte(nil), old.log...)
	if err := r.recover(); err != nil {
		t.Fatalf("recover: %v", err)
	}
	return r
}

func TestWALConformance(t *testing.T) { storagetest.Run(t, walBackend{}) }

// scriptedFaults returns its faults in order, then none.
type scriptedFaults struct{ next []walFault }

func (f *scriptedFaults) draw(n int) walFault {
	if len(f.next) == 0 {
		return walFault{}
	}
	d := f.next[0]
	f.next = f.next[1:]
	if d.mode == crashTorn && d.keep < 0 {
		d.keep = n + d.keep // negative keep counts back from the end
	}
	return d
}

func key(id uint64) core.Key { return core.Key{Space: core.SpaceTxn, ID: id} }

type snapshot struct {
	keys    map[core.Key]string
	journal []string
}

func snap(t *testing.T, s core.Storage) snapshot {
	t.Helper()
	out := snapshot{keys: map[core.Key]string{}}
	if err := s.Load(func(k core.Key, v []byte) error { out.keys[k] = string(v); return nil }); err != nil {
		t.Fatal(err)
	}
	if err := s.Journal(func(_ uint64, r []byte) error { out.journal = append(out.journal, string(r)); return nil }); err != nil {
		t.Fatal(err)
	}
	return out
}

// writeTwo commits a first batch cleanly, then a second batch of two puts
// and an append under the given fault, and returns the recovered store.
func writeTwo(t *testing.T, f walFault, mut mutation.Set) (*walStore, error) {
	t.Helper()
	faults := &scriptedFaults{next: []walFault{{}, f}}
	s := newWALStore(faults, mut, nil)
	var b core.Batch
	b.Put(key(1), []byte("one"))
	if err := s.Update(&b); err != nil {
		t.Fatalf("first Update: %v", err)
	}
	b.Reset()
	b.Put(key(2), []byte("two"))
	b.Put(key(3), []byte("three-long-value"))
	b.Append([]byte("j2"))
	err := s.Update(&b)
	if rerr := s.recover(); rerr != nil {
		t.Fatalf("recover: %v", rerr)
	}
	return s, err
}

func TestWALCrashModes(t *testing.T) {
	tests := []struct {
		name     string
		fault    walFault
		wantKeys int
		wantErr  bool
	}{
		{"none", walFault{}, 3, false},
		{"before", walFault{mode: crashBefore}, 1, true},
		{"torn header", walFault{mode: crashTorn, keep: 3}, 1, true},
		{"torn mid payload", walFault{mode: crashTorn, keep: walHeaderSize + walOpHeader + 3}, 1, true},
		{"torn last byte", walFault{mode: crashTorn, keep: -1}, 1, true},
		{"after", walFault{mode: crashAfter}, 3, true},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			s, err := writeTwo(t, tc.fault, mutation.Set{})
			if tc.wantErr != (err != nil) || (err != nil && !errors.Is(err, core.ErrCrashed)) {
				t.Fatalf("Update error = %v", err)
			}
			got := snap(t, s)
			if len(got.keys) != tc.wantKeys {
				t.Fatalf("keys after recovery = %v, want %d", got.keys, tc.wantKeys)
			}
			if tc.wantKeys == 3 && (len(got.journal) != 1 || got.journal[0] != "j2") {
				t.Fatalf("journal = %q", got.journal)
			}
			if tc.wantKeys == 1 && len(got.journal) != 0 {
				t.Fatalf("journal = %q, want empty", got.journal)
			}
		})
	}
}

func TestWALDeadUntilRecover(t *testing.T) {
	s := newWALStore(&scriptedFaults{next: []walFault{{mode: crashBefore}}}, mutation.Set{}, nil)
	var b core.Batch
	b.Put(key(1), []byte("x"))
	if err := s.Update(&b); !errors.Is(err, core.ErrCrashed) {
		t.Fatalf("first Update = %v", err)
	}
	if m := s.takeCrash(); m != crashBefore {
		t.Fatalf("takeCrash = %d", m)
	}
	if m := s.takeCrash(); m != crashNone {
		t.Fatalf("second takeCrash = %d", m)
	}
	if err := s.Update(&b); !errors.Is(err, core.ErrCrashed) {
		t.Fatalf("Update on a dead store = %v", err)
	}
	if err := s.recover(); err != nil {
		t.Fatal(err)
	}
	if err := s.Update(&b); err != nil {
		t.Fatalf("Update after recover = %v", err)
	}
}

func TestWALTornTailThenAppend(t *testing.T) {
	s, _ := writeTwo(t, walFault{mode: crashTorn, keep: 20}, mutation.Set{})
	var b core.Batch
	b.Put(key(9), []byte("nine"))
	if err := s.Update(&b); err != nil {
		t.Fatal(err)
	}
	if err := s.recover(); err != nil {
		t.Fatal(err)
	}
	got := snap(t, s)
	if got.keys[key(9)] != "nine" || got.keys[key(1)] != "one" || len(got.keys) != 2 {
		t.Fatalf("keys = %v", got.keys)
	}
}

func TestWALCorruptChecksumDiscarded(t *testing.T) {
	s, _ := writeTwo(t, walFault{}, mutation.Set{})
	s.log[len(s.log)-1] ^= 0xff
	if err := s.recover(); err != nil {
		t.Fatal(err)
	}
	if got := snap(t, s); len(got.keys) != 1 {
		t.Fatalf("keys after corrupt tail = %v", got.keys)
	}
}

func TestWALDeleteAndOverwrite(t *testing.T) {
	s := newWALStore(nil, mutation.Set{}, nil)
	var b core.Batch
	for i := uint64(10); i > 0; i-- {
		b.Put(key(i), []byte{byte(i)})
	}
	if err := s.Update(&b); err != nil {
		t.Fatal(err)
	}
	b.Reset()
	b.Delete(key(5))
	b.Delete(key(77))
	b.Put(key(3), []byte("x"))
	if err := s.Update(&b); err != nil {
		t.Fatal(err)
	}
	if err := s.recover(); err != nil {
		t.Fatal(err)
	}
	got := snap(t, s)
	if len(got.keys) != 9 || got.keys[key(3)] != "x" {
		t.Fatalf("keys = %v", got.keys)
	}
	if _, ok := got.keys[key(5)]; ok {
		t.Fatal("deleted key survived recovery")
	}
}

func TestWALLoadValuesCapped(t *testing.T) {
	s := newWALStore(nil, mutation.Set{}, nil)
	var b core.Batch
	b.Put(key(1), []byte("a"))
	b.Put(key(2), []byte("b"))
	if err := s.Update(&b); err != nil {
		t.Fatal(err)
	}
	_ = s.Load(func(_ core.Key, v []byte) error {
		_ = append(v, 'Z')
		return nil
	})
	if got := snap(t, s); got.keys[key(2)] != "b" {
		t.Fatalf("caller append overwrote the log: %v", got.keys)
	}
}
