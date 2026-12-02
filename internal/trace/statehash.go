package trace

import (
	"encoding/binary"
	"fmt"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// FNV-1a 64 parameters.
const (
	fnvOffset uint64 = 14695981039346656037
	fnvPrime  uint64 = 1099511628211
)

// stateHasher accumulates FNV-1a 64 without allocating.
type stateHasher struct {
	sum     uint64
	scratch [core.KeySize]byte
}

func (h *stateHasher) write(b []byte) {
	for _, c := range b {
		h.sum ^= uint64(c)
		h.sum *= fnvPrime
	}
}

func (h *stateHasher) writeLen(n int) {
	var b [4]byte
	binary.LittleEndian.PutUint32(b[:], uint32(n))
	h.write(b[:])
}

func (h *stateHasher) visitKey(k core.Key, v []byte) error {
	h.write(k.AppendKey(h.scratch[:0]))
	h.writeLen(len(v))
	h.write(v)
	return nil
}

func (h *stateHasher) visitRecord(_ uint64, rec []byte) error {
	h.writeLen(len(rec))
	h.write(rec)
	return nil
}

// ComputeStateHash returns the state hash defined in docs/TRACE_FORMAT.md:
// FNV-1a 64 over every node's storage in NodeID order. stores[i] belongs to
// NodeID i. A nil entry, such as the client, which has no storage, is
// skipped entirely. For each other node the hash covers the node id byte,
// then every key from Load in key order (9-byte key, uint32 value length,
// value), then every journal record (uint32 length, record).
func ComputeStateHash(stores []core.Storage) (uint64, error) {
	h := stateHasher{sum: fnvOffset}
	for i, s := range stores {
		if s == nil {
			continue
		}
		h.write([]byte{byte(i)})
		if err := s.Load(h.visitKey); err != nil {
			return 0, fmt.Errorf("state hash: load node %d: %w", i, err)
		}
		if err := s.Journal(h.visitRecord); err != nil {
			return 0, fmt.Errorf("state hash: journal node %d: %w", i, err)
		}
	}
	return h.sum, nil
}

// StateHash is ComputeStateHash in the form sim.Config.StateHash expects. A
// storage read error yields 0; call ComputeStateHash to see the error.
func StateHash(stores []core.Storage) uint64 {
	sum, err := ComputeStateHash(stores)
	if err != nil {
		return 0
	}
	return sum
}
