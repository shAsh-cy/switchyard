// Package storagetest is the conformance suite that every core.Storage
// implementation must pass (the Liskov rule in CONTRIBUTING.md). Each
// implementation's tests call Run with a Backend.
package storagetest

import (
	"bytes"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// Backend creates stores for the suite.
type Backend interface {
	// Fresh returns a new, empty store.
	Fresh(t *testing.T) core.Storage
	// Reopen simulates a process restart: it returns a store that reads the
	// durable contents of s. In-memory backends may return s itself.
	Reopen(t *testing.T, s core.Storage) core.Storage
}

// Run executes every conformance test against b.
func Run(t *testing.T, b Backend) {
	t.Helper()
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) { tc.run(t, b) })
	}
}

var cases = []struct {
	name string
	run  func(t *testing.T, b Backend)
}{
	{"EmptyLoad", testEmptyLoad},
	{"PutDeleteOrder", testPutDeleteOrder},
	{"JournalOrder", testJournalOrder},
	{"DurableAcrossReopen", testDurableAcrossReopen},
	{"BatchValuesCopied", testBatchValuesCopied},
	{"EmptyBatch", testEmptyBatch},
	{"DeleteMissing", testDeleteMissing},
	{"Overwrite", testOverwrite},
	{"OpOrderWithinBatch", testOpOrderWithinBatch},
	{"EmptyValues", testEmptyValues},
	{"LargeValues", testLargeValues},
	{"ManyKeysAllSpaces", testManyKeysAllSpaces},
	{"OrderingFullIDRange", testOrderingFullIDRange},
	{"LoadVisitorError", testLoadVisitorError},
	{"JournalVisitorError", testJournalVisitorError},
	{"JournalAcrossReopen", testJournalAcrossReopen},
	{"BatchBufferReuse", testBatchBufferReuse},
	{"MatchesReference", testMatchesReference},
	{"PruneEmpty", testPruneEmpty},
	{"PruneKeepsState", testPruneKeepsState},
}

type kv struct {
	k core.Key
	v []byte
}

func load(t *testing.T, s core.Storage) []kv {
	t.Helper()
	var out []kv
	err := s.Load(func(k core.Key, v []byte) error {
		out = append(out, kv{k, append([]byte(nil), v...)})
		return nil
	})
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	return out
}

func journal(t *testing.T, s core.Storage) [][]byte {
	t.Helper()
	var out [][]byte
	var want uint64 = 1
	err := s.Journal(func(seq uint64, rec []byte) error {
		if seq != want {
			t.Fatalf("journal seq = %d, want %d", seq, want)
		}
		want++
		out = append(out, append([]byte(nil), rec...))
		return nil
	})
	if err != nil {
		t.Fatalf("Journal: %v", err)
	}
	return out
}

func update(t *testing.T, s core.Storage, b *core.Batch) {
	t.Helper()
	if err := s.Update(b); err != nil {
		t.Fatalf("Update: %v", err)
	}
}

func testEmptyLoad(t *testing.T, b Backend) {
	s := b.Fresh(t)
	if got := load(t, s); len(got) != 0 {
		t.Fatalf("fresh store has %d keys", len(got))
	}
	if got := journal(t, s); len(got) != 0 {
		t.Fatalf("fresh store has %d journal records", len(got))
	}
}

func testPutDeleteOrder(t *testing.T, b Backend) {
	s := b.Fresh(t)
	var batch core.Batch
	batch.Put(core.Key{Space: core.SpaceTxn, ID: 9}, []byte("t9"))
	batch.Put(core.Key{Space: core.SpaceAccount, ID: 300}, []byte("a300"))
	batch.Put(core.Key{Space: core.SpaceAccount, ID: 2}, []byte("a2"))
	batch.Put(core.Key{Space: core.SpaceTxn, ID: 1}, []byte("t1"))
	update(t, s, &batch)
	batch.Reset()
	batch.Delete(core.Key{Space: core.SpaceTxn, ID: 9})
	batch.Put(core.Key{Space: core.SpaceAccount, ID: 2}, []byte("a2'"))
	update(t, s, &batch)

	assertKV(t, load(t, s), []kv{
		{core.Key{Space: core.SpaceAccount, ID: 2}, []byte("a2'")},
		{core.Key{Space: core.SpaceAccount, ID: 300}, []byte("a300")},
		{core.Key{Space: core.SpaceTxn, ID: 1}, []byte("t1")},
	})
}

// assertKV fails unless got equals want key for key and byte for byte.
func assertKV(t *testing.T, got, want []kv) {
	t.Helper()
	if len(got) != len(want) {
		t.Fatalf("got %d keys, want %d", len(got), len(want))
	}
	for i := range want {
		if got[i].k != want[i].k || !bytes.Equal(got[i].v, want[i].v) {
			t.Fatalf("key %d = %+v %q, want %+v %q", i, got[i].k, got[i].v, want[i].k, want[i].v)
		}
	}
}

// assertJournal fails unless got equals want record for record.
func assertJournal(t *testing.T, got, want [][]byte) {
	t.Helper()
	if len(got) != len(want) {
		t.Fatalf("got %d records, want %d", len(got), len(want))
	}
	for i := range want {
		if !bytes.Equal(got[i], want[i]) {
			t.Fatalf("record %d = %q, want %q", i+1, got[i], want[i])
		}
	}
}

func testJournalOrder(t *testing.T, b Backend) {
	s := b.Fresh(t)
	var batch core.Batch
	batch.Append([]byte("one"))
	batch.Append([]byte("two"))
	update(t, s, &batch)
	batch.Reset()
	batch.Append([]byte("three"))
	update(t, s, &batch)
	got := journal(t, s)
	want := []string{"one", "two", "three"}
	if len(got) != len(want) {
		t.Fatalf("got %d records, want %d", len(got), len(want))
	}
	for i := range want {
		if string(got[i]) != want[i] {
			t.Fatalf("record %d = %q, want %q", i, got[i], want[i])
		}
	}
}

func testDurableAcrossReopen(t *testing.T, b Backend) {
	s := b.Fresh(t)
	var batch core.Batch
	batch.Put(core.Key{Space: core.SpaceMeta, ID: 1}, []byte("x"))
	batch.Append([]byte("j"))
	update(t, s, &batch)
	r := b.Reopen(t, s)
	if got := load(t, r); len(got) != 1 || string(got[0].v) != "x" {
		t.Fatalf("after reopen: %+v", got)
	}
	if got := journal(t, r); len(got) != 1 || string(got[0]) != "j" {
		t.Fatalf("journal after reopen: %q", got)
	}
}

func testBatchValuesCopied(t *testing.T, b Backend) {
	s := b.Fresh(t)
	var batch core.Batch
	v := []byte("orig")
	batch.Put(core.Key{Space: core.SpaceMeta, ID: 1}, v)
	update(t, s, &batch)
	copy(v, "XXXX")
	batch.Reset()
	batch.Put(core.Key{Space: core.SpaceMeta, ID: 2}, []byte("other"))
	update(t, s, &batch)
	if got := load(t, s); string(got[0].v) != "orig" {
		t.Fatalf("store aliased caller or batch memory: %q", got[0].v)
	}
}
