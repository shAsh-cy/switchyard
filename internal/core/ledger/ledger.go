// Package ledger implements one bank's double-entry ledger
// (docs/PROTOCOL.md §2).
//
// A posting moves a positive amount from one account to another account of
// the same bank, so the sum of all balances in the bank (the trial balance)
// is always zero. The ledger refuses a posting that would take a customer or
// holds account below zero, cross banks, or overflow.
//
// The ledger keeps its balances in memory and stages every effect into a
// caller-supplied core.Batch: one account Put per touched account, one
// journal Append per posting, and one Put of the journal head. The owner
// commits the batch with Storage.Update. If the commit fails, the owner must
// discard the ledger and rebuild it from storage with Restore, because the
// in-memory balances already include the staged postings.
//
// # Persisted encodings
//
// All integers are little-endian.
//
// Account value (key SpaceAccount, ID = AccountID), 24 bytes:
//
//	offset 0   int64   balance in paise
//	offset 8   uint64  tenant
//	offset 16  int64   opening balance in paise, as requested when the
//	                   account was opened (0 for system accounts)
//
// A 16-byte value written before the opening balance was recorded is still
// read; its opening balance is unknown.
//
// Journal head (key SpaceMeta, ID = HeadID), 40 bytes:
//
//	offset 0  uint64    sequence number of the last journal record (0 if none)
//	offset 8  [32]byte  SHA-256 of the last journal record (zero if none)
//
// Journal record (one Append per posting), RecordSize bytes:
//
//	offset 0   uint8     record version, 1
//	offset 1   uint8     kind: the MsgKind of the request that caused the
//	                     posting (MsgNone for genesis, MsgOpenAccount for an
//	                     opened account)
//	offset 2   6 bytes   zero
//	offset 8   uint64    sequence number, from 1, equal to the storage journal
//	                     sequence number
//	offset 16  uint64    txn (0 for opening balances)
//	offset 24  uint64    from account
//	offset 32  uint64    to account
//	offset 40  int64     amount in paise, positive
//	offset 48  [32]byte  SHA-256 of the previous record, zero for the first
//
// The records form a hash chain per bank: each record carries the SHA-256 of
// the complete encoding of its predecessor. VerifyJournal re-walks the chain.
package ledger

import (
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"fmt"
	"slices"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/ordered"
)

// HeadID is the SpaceMeta key ID under which the ledger stores its journal
// head. Owners must not use it for anything else.
const HeadID uint64 = 1

// Encoding sizes.
const (
	// AccountValueSize is the size of an encoded account value.
	AccountValueSize = 24
	// legacyAccountValueSize is the size of an account value written
	// before the opening balance was recorded.
	legacyAccountValueSize = 16
	// HeadValueSize is the size of the encoded journal head.
	HeadValueSize = 8 + sha256.Size
	// RecordSize is the size of one journal record.
	RecordSize = 48 + sha256.Size
	// RecordVersion is the first byte of every journal record.
	RecordVersion = 1
)

// Sentinel errors of this package. Postings refused for lack of money return
// core.ErrInsufficientFunds and unknown accounts core.ErrUnknownAccount.
var (
	// ErrInvalidPosting reports a non-positive amount or a posting from an
	// account to itself.
	ErrInvalidPosting = errors.New("ledger: invalid posting")
	// ErrCrossBank reports an account that does not belong to the ledger's bank.
	ErrCrossBank = errors.New("ledger: account belongs to another bank")
	// ErrAccountExists reports an attempt to open an account twice.
	ErrAccountExists = errors.New("ledger: account already exists")
)

// Posting is one movement of money between two accounts of the same bank.
type Posting struct {
	Txn    core.TxnID
	From   core.AccountID
	To     core.AccountID
	Amount core.Paise
	// Kind is the request kind that caused the posting.
	Kind core.MsgKind
}

type account struct {
	balance core.Paise
	tenant  core.TenantID
	opening core.Paise // unknownOpening for a legacy value
}

// unknownOpening marks the opening balance of a legacy account value.
const unknownOpening core.Paise = -1

// Ledger is one bank's double-entry ledger. It is not safe for concurrent use;
// actors are single-threaded.
type Ledger struct {
	accounts map[core.AccountID]account
	buf      []byte
	head     [sha256.Size]byte
	seq      uint64
	bank     core.NodeID
}

// systemAccounts are the account numbers every bank has from the start.
var systemAccounts = [...]uint64{core.AcctFunding, core.AcctHolds, core.AcctPayable, core.AcctReceivable}

// New returns an empty ledger for bank, holding only the system accounts with
// zero balances.
func New(bank core.NodeID) *Ledger {
	l := &Ledger{
		bank:     bank,
		accounts: make(map[core.AccountID]account),
		buf:      make([]byte, 0, RecordSize),
	}
	for _, n := range systemAccounts {
		l.accounts[core.NewAccountID(bank, n)] = account{}
	}
	return l
}

// Restore loads one stored key into the ledger during recovery. It reports
// whether the key belongs to the ledger. Keys must be visited in Load order.
func (l *Ledger) Restore(k core.Key, v []byte) (bool, error) {
	switch {
	case k.Space == core.SpaceAccount:
		a, err := decodeAccount(v)
		if err != nil {
			return true, fmt.Errorf("ledger: account %d: %w", k.ID, err)
		}
		id := core.AccountID(k.ID)
		if id.Bank() != l.bank {
			return true, fmt.Errorf("ledger: account %d: %w", k.ID, ErrCrossBank)
		}
		l.accounts[id] = a
		return true, nil
	case k.Space == core.SpaceMeta && k.ID == HeadID:
		if len(v) != HeadValueSize {
			return true, fmt.Errorf("ledger: journal head: %w", core.ErrCorrupt)
		}
		l.seq = binary.LittleEndian.Uint64(v)
		copy(l.head[:], v[8:])
		return true, nil
	}
	return false, nil
}

// Exists reports whether account a exists.
func (l *Ledger) Exists(a core.AccountID) bool {
	_, ok := l.accounts[a]
	return ok
}

// Balance returns the balance of a and whether a exists.
func (l *Ledger) Balance(a core.AccountID) (core.Paise, bool) {
	acc, ok := l.accounts[a]
	return acc.balance, ok
}

// Tenant returns the tenant a was opened for and whether a exists.
func (l *Ledger) Tenant(a core.AccountID) (core.TenantID, bool) {
	acc, ok := l.accounts[a]
	return acc.tenant, ok
}

// Opening returns the opening balance recorded when a was opened, and
// whether it is known: a exists and its value records it.
func (l *Ledger) Opening(a core.AccountID) (core.Paise, bool) {
	acc, ok := l.accounts[a]
	return acc.opening, ok && acc.opening != unknownOpening
}

// Seq returns the sequence number of the last journal record.
func (l *Ledger) Seq() uint64 { return l.seq }

// Balances visits every account in ascending AccountID order. It allocates
// and belongs on audit paths.
func (l *Ledger) Balances(visit func(a core.AccountID, balance core.Paise)) {
	for _, a := range ordered.Keys(l.accounts) {
		visit(a, l.accounts[a].balance)
	}
}

// Open creates customer account a with a zero balance for tenant, recording
// the opening balance it is opened with, and stages it into b. Post the
// opening balance separately.
func (l *Ledger) Open(a core.AccountID, tenant core.TenantID, opening core.Paise, b *core.Batch) error {
	if a.Bank() != l.bank {
		return fmt.Errorf("ledger: open %d: %w", uint64(a), ErrCrossBank)
	}
	if a.Kind() != core.KindCustomer {
		return fmt.Errorf("ledger: open %d: %w", uint64(a), core.ErrUnknownAccount)
	}
	if l.Exists(a) {
		return fmt.Errorf("ledger: open %d: %w", uint64(a), ErrAccountExists)
	}
	l.accounts[a] = account{tenant: tenant, opening: opening}
	l.stageAccount(a, b)
	return nil
}

// Check reports whether p would be accepted, without changing anything.
func (l *Ledger) Check(p Posting) error {
	_, _, err := l.apply(p)
	return err
}

// Post applies p to the in-memory balances and stages its effects into b.
// A refused posting changes nothing.
func (l *Ledger) Post(p Posting, b *core.Batch) error {
	from, to, err := l.apply(p)
	if err != nil {
		return err
	}
	l.accounts[p.From] = from
	l.accounts[p.To] = to
	l.stageAccount(p.From, b)
	l.stageAccount(p.To, b)
	l.seq++
	l.buf = appendRecord(l.buf[:0], l.seq, &p, &l.head)
	b.Append(l.buf)
	l.head = sha256.Sum256(l.buf)
	l.buf = binary.LittleEndian.AppendUint64(l.buf[:0], l.seq)
	l.buf = append(l.buf, l.head[:]...)
	b.Put(core.Key{Space: core.SpaceMeta, ID: HeadID}, l.buf)
	return nil
}

// apply computes the two account values after p, or the reason p is refused.
func (l *Ledger) apply(p Posting) (from, to account, err error) {
	if p.Amount <= 0 || p.From == p.To {
		return from, to, fmt.Errorf("ledger: post %d: %w", int64(p.Amount), ErrInvalidPosting)
	}
	if p.From.Bank() != l.bank || p.To.Bank() != l.bank {
		return from, to, fmt.Errorf("ledger: post %d to %d: %w", uint64(p.From), uint64(p.To), ErrCrossBank)
	}
	from, okFrom := l.accounts[p.From]
	to, okTo := l.accounts[p.To]
	if !okFrom || !okTo {
		return from, to, fmt.Errorf("ledger: post %d to %d: %w", uint64(p.From), uint64(p.To), core.ErrUnknownAccount)
	}
	if from.balance, err = from.balance.Sub(p.Amount); err != nil {
		return from, to, fmt.Errorf("ledger: debit %d: %w", uint64(p.From), err)
	}
	if to.balance, err = to.balance.Add(p.Amount); err != nil {
		return from, to, fmt.Errorf("ledger: credit %d: %w", uint64(p.To), err)
	}
	if from.balance < 0 && mustStayNonNegative(p.From) {
		return from, to, fmt.Errorf("ledger: debit %d: %w", uint64(p.From), core.ErrInsufficientFunds)
	}
	return from, to, nil
}

// mustStayNonNegative reports whether a is a customer or holds account.
func mustStayNonNegative(a core.AccountID) bool {
	switch a.Kind() {
	case core.KindCustomer, core.KindHolds:
		return true
	case core.KindFunding, core.KindPayable, core.KindReceivable, core.KindReserved:
		return false
	}
	return false
}

func (l *Ledger) stageAccount(a core.AccountID, b *core.Batch) {
	acc := l.accounts[a]
	l.buf = binary.LittleEndian.AppendUint64(l.buf[:0], uint64(acc.balance))
	l.buf = binary.LittleEndian.AppendUint64(l.buf, uint64(acc.tenant))
	l.buf = binary.LittleEndian.AppendUint64(l.buf, uint64(acc.opening))
	b.Put(core.Key{Space: core.SpaceAccount, ID: uint64(a)}, l.buf)
}

func decodeAccount(v []byte) (account, error) {
	if len(v) != AccountValueSize && len(v) != legacyAccountValueSize {
		return account{}, core.ErrCorrupt
	}
	acc := account{
		balance: core.Paise(binary.LittleEndian.Uint64(v)),
		tenant:  core.TenantID(binary.LittleEndian.Uint64(v[8:])),
		opening: unknownOpening,
	}
	if len(v) == AccountValueSize {
		acc.opening = core.Paise(binary.LittleEndian.Uint64(v[16:]))
	}
	return acc, nil
}

// Record is a decoded journal record.
type Record struct {
	Seq     uint64
	Posting Posting
	Prev    [sha256.Size]byte
}

// AppendRecord appends the RecordSize-byte encoding of r to dst.
func AppendRecord(dst []byte, r *Record) []byte {
	return appendRecord(dst, r.Seq, &r.Posting, &r.Prev)
}

func appendRecord(dst []byte, seq uint64, p *Posting, prev *[sha256.Size]byte) []byte {
	dst = append(dst, RecordVersion, byte(p.Kind), 0, 0, 0, 0, 0, 0)
	dst = binary.LittleEndian.AppendUint64(dst, seq)
	dst = binary.LittleEndian.AppendUint64(dst, uint64(p.Txn))
	dst = binary.LittleEndian.AppendUint64(dst, uint64(p.From))
	dst = binary.LittleEndian.AppendUint64(dst, uint64(p.To))
	dst = binary.LittleEndian.AppendUint64(dst, uint64(p.Amount))
	return append(dst, prev[:]...)
}

// DecodeRecord decodes one journal record. It returns core.ErrCorrupt for a
// record of the wrong size or version.
func DecodeRecord(b []byte, r *Record) error {
	const padStart, padEnd = 2, 8
	if len(b) != RecordSize || b[0] != RecordVersion || slices.ContainsFunc(b[padStart:padEnd], nonZero) {
		return core.ErrCorrupt
	}
	le := binary.LittleEndian
	r.Posting.Kind = core.MsgKind(b[1])
	r.Seq = le.Uint64(b[8:])
	r.Posting.Txn = core.TxnID(le.Uint64(b[16:]))
	r.Posting.From = core.AccountID(le.Uint64(b[24:]))
	r.Posting.To = core.AccountID(le.Uint64(b[32:]))
	r.Posting.Amount = core.Paise(le.Uint64(b[40:]))
	copy(r.Prev[:], b[48:])
	return nil
}

func nonZero(c byte) bool { return c != 0 }
