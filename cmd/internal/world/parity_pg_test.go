//go:build pg

package world_test

import (
	"testing"

	"github.com/shAsh-cy/switchyard/internal/runtime/runtimetest"
	"github.com/shAsh-cy/switchyard/internal/sim"
)

// TestStorageParityPostgreSQL runs the seed corpus once on the simulator's
// WAL store and once on pgstore, in a fresh namespace per run, with storage
// faults limited to crashes before the write, and requires the same trace
// SHA-256 and state hash. Run it with make pg-parity.
func TestStorageParityPostgreSQL(t *testing.T) {
	checkParityCorpus(t, func(t *testing.T) sim.StorageFactory {
		return sim.StorageFactory(runtimetest.PGStores(t))
	})
}
