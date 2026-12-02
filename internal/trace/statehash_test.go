package trace_test

import (
	"encoding/binary"
	"errors"
	"hash/fnv"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/memstore"
	"github.com/shAsh-cy/switchyard/internal/trace"
)

// TestStateHashMatchesSpec recomputes the hash with the standard library's
// FNV-1a implementation, following docs/TRACE_FORMAT.md step by step.
func TestStateHashMatchesSpec(t *testing.T) {
	psp, sw := memstore.New(), memstore.New()
	var b core.Batch
	b.Put(core.Key{Space: core.SpaceIdem, ID: 3}, []byte("idem"))
	b.Put(core.Key{Space: core.SpaceMeta, ID: 1}, []byte{1, 2})
	b.Append([]byte("journal-1"))
	b.Append([]byte("j2"))
	if err := psp.Update(&b); err != nil {
		t.Fatal(err)
	}
	b.Reset()
	b.Put(core.Key{Space: core.SpaceTxn, ID: 1 << 40}, nil)
	if err := sw.Update(&b); err != nil {
		t.Fatal(err)
	}
	stores := []core.Storage{nil, psp, sw}

	h := fnv.New64a()
	le := binary.LittleEndian
	writeNode := func(id byte, kv [][2][]byte, journal [][]byte) {
		h.Write([]byte{id})
		for _, p := range kv {
			h.Write(p[0])
			h.Write(le.AppendUint32(nil, uint32(len(p[1]))))
			h.Write(p[1])
		}
		for _, rec := range journal {
			h.Write(le.AppendUint32(nil, uint32(len(rec))))
			h.Write(rec)
		}
	}
	key := func(k core.Key) []byte { return k.AppendKey(nil) }
	writeNode(1, [][2][]byte{
		{key(core.Key{Space: core.SpaceMeta, ID: 1}), {1, 2}},
		{key(core.Key{Space: core.SpaceIdem, ID: 3}), []byte("idem")},
	}, [][]byte{[]byte("journal-1"), []byte("j2")})
	writeNode(2, [][2][]byte{{key(core.Key{Space: core.SpaceTxn, ID: 1 << 40}), nil}}, nil)

	got, err := trace.ComputeStateHash(stores)
	if err != nil {
		t.Fatal(err)
	}
	if got != h.Sum64() || trace.StateHash(stores) != got {
		t.Fatalf("state hash = %#x, want %#x", got, h.Sum64())
	}
	if trace.StateHash([]core.Storage{nil, sw, psp}) == got {
		t.Fatal("hash must depend on node order")
	}
}

type failingStore struct{ memstore.Store }

func (*failingStore) Load(func(core.Key, []byte) error) error { return errTest }

var errTest = errors.New("test failure")

func TestStateHashReportsLoadError(t *testing.T) {
	if _, err := trace.ComputeStateHash([]core.Storage{&failingStore{}}); !errors.Is(err, errTest) {
		t.Fatalf("err = %v", err)
	}
	if trace.StateHash([]core.Storage{&failingStore{}}) != 0 {
		t.Fatal("StateHash must return 0 on error")
	}
}
