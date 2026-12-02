package ledger

import (
	"crypto/sha256"
	"encoding/binary"
	"fmt"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/ordered"
)

// VerifyJournal re-walks the journal of one bank's storage. It checks that
// every record is well formed, that sequence numbers match the storage
// journal, that each record carries the SHA-256 of its predecessor, that each
// posting is positive and stays inside one bank, that the stored journal head
// names the last record, and that replaying the postings reproduces every
// stored account balance. Every failure wraps core.ErrCorrupt.
func VerifyJournal(s core.Storage) error {
	v := verifier{balances: make(map[core.AccountID]core.Paise)}
	if err := s.Journal(v.record); err != nil {
		return fmt.Errorf("ledger: verify journal: %w", err)
	}
	if err := s.Load(v.stored); err != nil {
		return fmt.Errorf("ledger: verify state: %w", err)
	}
	return v.finish()
}

type verifier struct {
	balances map[core.AccountID]core.Paise
	seen     map[core.AccountID]bool
	prev     [sha256.Size]byte
	seq      uint64
	head     bool
	bank     core.NodeID
}

func corrupt(seq uint64, what string) error {
	return fmt.Errorf("ledger: journal record %d: %s: %w", seq, what, core.ErrCorrupt)
}

func (v *verifier) record(seq uint64, rec []byte) error {
	var r Record
	if err := DecodeRecord(rec, &r); err != nil {
		return corrupt(seq, "malformed")
	}
	if r.Seq != seq || seq != v.seq+1 {
		return corrupt(seq, "sequence number")
	}
	if r.Prev != v.prev {
		return corrupt(seq, "hash chain broken")
	}
	p := r.Posting
	if p.Amount <= 0 || p.From == p.To || p.From.Bank() != p.To.Bank() {
		return corrupt(seq, "invalid posting")
	}
	if v.seq == 0 {
		v.bank = p.From.Bank()
	} else if p.From.Bank() != v.bank {
		return corrupt(seq, "posting for another bank")
	}
	from, err := v.balances[p.From].Sub(p.Amount)
	if err != nil {
		return corrupt(seq, "overflow")
	}
	to, err := v.balances[p.To].Add(p.Amount)
	if err != nil {
		return corrupt(seq, "overflow")
	}
	v.balances[p.From], v.balances[p.To] = from, to
	v.seq = seq
	v.prev = sha256.Sum256(rec)
	return nil
}

func (v *verifier) stored(k core.Key, val []byte) error {
	switch {
	case k.Space == core.SpaceAccount:
		a, err := decodeAccount(val)
		if err != nil {
			return fmt.Errorf("ledger: account %d: %w", k.ID, err)
		}
		id := core.AccountID(k.ID)
		if a.balance != v.balances[id] {
			return fmt.Errorf("ledger: account %d balance %d, journal gives %d: %w",
				k.ID, int64(a.balance), int64(v.balances[id]), core.ErrCorrupt)
		}
		if v.seen == nil {
			v.seen = make(map[core.AccountID]bool)
		}
		v.seen[id] = true
	case k.Space == core.SpaceMeta && k.ID == HeadID:
		if len(val) != HeadValueSize || binary.LittleEndian.Uint64(val) != v.seq ||
			[sha256.Size]byte(val[8:]) != v.prev {
			return fmt.Errorf("ledger: journal head does not name the last record: %w", core.ErrCorrupt)
		}
		v.head = true
	}
	return nil
}

func (v *verifier) finish() error {
	if v.seq > 0 && !v.head {
		return fmt.Errorf("ledger: journal head missing: %w", core.ErrCorrupt)
	}
	for _, id := range ordered.Keys(v.balances) {
		if v.balances[id] != 0 && !v.seen[id] {
			return fmt.Errorf("ledger: account %d in journal but not stored: %w", uint64(id), core.ErrCorrupt)
		}
	}
	return nil
}
