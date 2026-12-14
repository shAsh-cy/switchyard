// Package memstore is the reference in-memory implementation of core.Storage.
// It is used by unit tests and as the conformance baseline in
// internal/storagetest. It never fails and has no crash model; the
// simulator's write-ahead-log store adds crashes and torn writes.
package memstore

import (
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/ordered"
)

// Store is an in-memory core.Storage. The zero value is not usable; call New.
type Store struct {
	kv      map[uint64]map[uint64][]byte // space -> id -> value
	journal [][]byte
}

// New returns an empty Store.
func New() *Store {
	return &Store{kv: make(map[uint64]map[uint64][]byte)}
}

// Update applies b atomically. It never fails.
func (s *Store) Update(b *core.Batch) error {
	for i := 0; i < b.Len(); i++ {
		s.apply(b.Op(i))
	}
	return nil
}

func (s *Store) apply(op core.Op) {
	space := uint64(op.Key.Space)
	switch op.Kind {
	case core.OpPut:
		m := s.kv[space]
		if m == nil {
			m = make(map[uint64][]byte)
			s.kv[space] = m
		}
		m[op.Key.ID] = append([]byte(nil), op.Value...)
	case core.OpDelete:
		delete(s.kv[space], op.Key.ID)
	case core.OpAppend:
		s.journal = append(s.journal, append([]byte(nil), op.Value...))
	}
}

// Load visits every key in ascending (Space, ID) order.
func (s *Store) Load(visit func(k core.Key, v []byte) error) error {
	for _, space := range ordered.Keys(s.kv) {
		m := s.kv[space]
		for _, id := range ordered.Keys(m) {
			if err := visit(core.Key{Space: core.Space(space), ID: id}, m[id]); err != nil {
				return err
			}
		}
	}
	return nil
}

// Journal visits every appended record in order, numbered from 1.
func (s *Store) Journal(visit func(seq uint64, rec []byte) error) error {
	for i, rec := range s.journal {
		if err := visit(uint64(i)+1, rec); err != nil {
			return err
		}
	}
	return nil
}

// Prune rebuilds every key space's map from its live keys. A Go map keeps
// the memory of deleted entries, so without this a store whose actor
// prunes settled records would hold the memory of every record it ever
// had. The rebuilt maps hold the same keys and values.
func (s *Store) Prune() error {
	for _, space := range ordered.Keys(s.kv) {
		old := s.kv[space]
		if len(old) == 0 {
			delete(s.kv, space)
			continue
		}
		m := make(map[uint64][]byte, len(old))
		for _, id := range ordered.Keys(old) {
			m[id] = old[id]
		}
		s.kv[space] = m
	}
	return nil
}
