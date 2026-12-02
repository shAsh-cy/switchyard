package world_test

import (
	"errors"
	"strconv"
	"testing"

	"github.com/shAsh-cy/switchyard/cmd/internal/world"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/memstore"
	"github.com/shAsh-cy/switchyard/internal/sim"
	"github.com/shAsh-cy/switchyard/internal/trace"
)

// parityProfiles are the profiles the fixed seeds run under in a parity
// test, in addition to the corpus entries with their own profiles.
var parityProfiles = []string{"swarm", "crashy"}

// parityEntries is the unmutated seed corpus plus every fixed seed under
// each of parityProfiles. Mutation seeds are left out: they stop at a
// violation, and parity is about correct runs.
func parityEntries(t *testing.T) []world.CorpusEntry {
	t.Helper()
	var entries []world.CorpusEntry
	for _, e := range readCorpus(t, seedsDir) {
		if e.Mutation == "" {
			entries = append(entries, e)
		}
	}
	for _, p := range parityProfiles {
		for _, s := range fixedSeeds {
			entries = append(entries, world.CorpusEntry{Seed: s, Profile: p, Where: "fixed-" + p})
		}
	}
	return entries
}

// runParity runs the seed of e twice in record mode with storage faults
// limited to crashes before the write: once on the simulator's WAL store and
// once on stores from plugged. It fails t unless both runs produce the same
// trace SHA-256 and the same nonzero state hash, and returns the number of
// crashes inside Storage.Update that the runs went through.
func runParity(t *testing.T, e world.CorpusEntry, plugged sim.StorageFactory) int {
	t.Helper()
	opts := world.Options{Seed: e.Seed, Profile: e.Profile, Mode: sim.ModeRecord,
		StorageFaults: sim.StorageFaultsBeforeCommit}
	wal, err := world.Run(opts)
	if err != nil {
		t.Fatalf("WAL run: %v", err)
	}
	opts.Storage = plugged
	got, err := world.Run(opts)
	if err != nil {
		t.Fatalf("plugged run: %v", err)
	}
	if v := wal.Result.Violation; v != nil {
		t.Fatalf("WAL run violated an invariant: %+v", *v)
	}
	if h1, h2 := trace.Hash(wal.Trace), trace.Hash(got.Trace); h1 != h2 {
		t.Fatalf("trace SHA-256 differs: WAL %x (%d bytes), plugged %x (%d bytes)", h1, len(wal.Trace), h2, len(got.Trace))
	}
	if wal.Result.StateHash == 0 || wal.Result.StateHash != got.Result.StateHash {
		t.Fatalf("state hash: WAL %#x, plugged %#x", wal.Result.StateHash, got.Result.StateHash)
	}
	return storageCrashes(t, wal.Trace)
}

// storageCrashes counts the crashes inside a step that a trace records.
func storageCrashes(t *testing.T, file []byte) int {
	t.Helper()
	d, err := trace.NewDecoder(file)
	if err != nil {
		t.Fatal(err)
	}
	n := 0
	for ev := range d.All() {
		if ev.Kind != core.EvCrash || ev.Flags&core.FlagMidStep == 0 {
			continue
		}
		if ev.Flags&core.FlagTorn != 0 {
			t.Fatalf("torn write under crash-before-commit faults: event %d", ev.Seq)
		}
		n++
	}
	return n
}

// checkParityCorpus runs runParity over parityEntries and requires that the
// corpus as a whole exercised crashes inside Storage.Update.
func checkParityCorpus(t *testing.T, plugged func(t *testing.T) sim.StorageFactory) {
	t.Helper()
	crashes := 0
	for _, e := range parityEntries(t) {
		t.Run(e.Where+"/"+e.Profile+"/"+strconv.FormatUint(e.Seed, 10), func(t *testing.T) {
			crashes += runParity(t, e, plugged(t))
		})
	}
	t.Logf("crashes inside Storage.Update across the corpus: %d", crashes)
	if !t.Failed() && crashes == 0 {
		t.Fatal("no run crashed inside Storage.Update; the parity corpus does not exercise storage faults")
	}
}

// memStores returns a factory of fresh memstores.
func memStores(*testing.T) sim.StorageFactory {
	return func(core.NodeID) (core.Storage, error) { return memstore.New(), nil }
}

// TestStorageParityMemstore checks the plugged-store path of the simulator
// against the reference in-memory store, without a database.
func TestStorageParityMemstore(t *testing.T) {
	checkParityCorpus(t, memStores)
}

func TestPluggedStoreNeedsBeforeCommitFaults(t *testing.T) {
	_, err := world.Run(world.Options{Seed: 1, Storage: memStores(t)})
	if !errors.Is(err, sim.ErrConfig) {
		t.Fatalf("err = %v, want sim.ErrConfig", err)
	}
	_, err = world.Run(world.Options{Seed: 1, StorageFaults: 9})
	if !errors.Is(err, sim.ErrConfig) {
		t.Fatalf("err = %v, want sim.ErrConfig", err)
	}
}

// TestPluggedStoreFailureEndsRun checks that a store error ends the run
// instead of passing for a simulated crash.
func TestPluggedStoreFailureEndsRun(t *testing.T) {
	errBroken := errors.New("broken store")
	opts := world.Options{Seed: 1, StorageFaults: sim.StorageFaultsBeforeCommit,
		Storage: func(core.NodeID) (core.Storage, error) { return failingStore{memstore.New(), errBroken}, nil }}
	if _, err := world.Run(opts); !errors.Is(err, errBroken) {
		t.Fatalf("err = %v, want the store's error", err)
	}
	opts.Storage = func(core.NodeID) (core.Storage, error) { return nil, errBroken }
	if _, err := world.Run(opts); !errors.Is(err, errBroken) {
		t.Fatalf("factory error: err = %v", err)
	}
}

type failingStore struct {
	*memstore.Store
	err error
}

func (f failingStore) Update(*core.Batch) error { return f.err }
