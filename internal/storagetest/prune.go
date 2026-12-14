package storagetest

import (
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
)

func prune(t *testing.T, s core.Storage) {
	t.Helper()
	if err := s.Prune(); err != nil {
		t.Fatalf("Prune: %v", err)
	}
}

// testPruneEmpty checks that a fresh store prunes to an empty store that
// still accepts writes.
func testPruneEmpty(t *testing.T, b Backend) {
	s := b.Fresh(t)
	prune(t, s)
	assertKV(t, load(t, s), nil)
	assertJournal(t, journal(t, s), nil)
	var batch core.Batch
	batch.Put(core.Key{Space: core.SpaceMeta, ID: 1}, []byte("x"))
	batch.Append([]byte("j"))
	update(t, s, &batch)
	prune(t, s)
	r := b.Reopen(t, s)
	assertKV(t, load(t, r), []kv{{core.Key{Space: core.SpaceMeta, ID: 1}, []byte("x")}})
	assertJournal(t, journal(t, r), [][]byte{[]byte("j")})
}

// testPruneKeepsState checks that Prune changes nothing Load or Journal
// visit, before and after a restart, that a deleted key stays deleted, and
// that writes after Prune continue the journal without a gap.
func testPruneKeepsState(t *testing.T, b Backend) {
	const records = 40
	s := b.Fresh(t)
	var batch core.Batch
	for id := uint64(1); id <= records; id++ {
		batch.Put(core.Key{Space: core.SpaceTxn, ID: id}, []byte{byte(id)})
		batch.Put(core.Key{Space: core.SpaceInbox, ID: id << 8}, []byte{byte(id), 1})
		batch.Append([]byte{byte(id)})
	}
	update(t, s, &batch)
	batch.Reset()
	for id := uint64(1); id <= records; id++ {
		switch id % 3 {
		case 0:
			batch.Delete(core.Key{Space: core.SpaceTxn, ID: id})
			batch.Delete(core.Key{Space: core.SpaceInbox, ID: id << 8})
		case 1:
			batch.Put(core.Key{Space: core.SpaceTxn, ID: id}, []byte{byte(id), 2})
		}
	}
	update(t, s, &batch)
	wantKV, wantJournal := load(t, s), journal(t, s)
	prune(t, s)
	assertKV(t, load(t, s), wantKV)
	assertJournal(t, journal(t, s), wantJournal)
	r := b.Reopen(t, s)
	assertKV(t, load(t, r), wantKV)
	assertJournal(t, journal(t, r), wantJournal)

	batch.Reset()
	batch.Put(core.Key{Space: core.SpaceTxn, ID: 3}, []byte("back"))
	batch.Append([]byte("after"))
	update(t, r, &batch)
	prune(t, r)
	r = b.Reopen(t, r)
	if got := load(t, r); len(got) != len(wantKV)+1 {
		t.Fatalf("after a put and Prune: %d keys, want %d", len(got), len(wantKV)+1)
	}
	j := journal(t, r)
	if len(j) != len(wantJournal)+1 || string(j[len(j)-1]) != "after" {
		t.Fatalf("journal after Prune: %d records, want %d ending in %q", len(j), len(wantJournal)+1, "after")
	}
}
