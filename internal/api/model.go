package api

import (
	"context"
	"errors"
	"time"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/runtime"
)

// Repository errors. Implementations wrap or return them so that handlers
// can map them with errors.Is.
var (
	// ErrNotFound reports a record that does not exist.
	ErrNotFound = errors.New("api: not found")
	// ErrConflict reports a uniqueness violation, such as a reused ID.
	ErrConflict = errors.New("api: conflict")
)

// Sandbox is an ephemeral tenant. Its ID is the core.TenantID that banks
// record on its accounts.
type Sandbox struct {
	ID        core.TenantID
	CreatedAt time.Time
	ExpiresAt time.Time
	// Origin is a keyed digest of the creating client's IP address, used to
	// cap sandboxes per IP without storing the address.
	Origin string
}

// KeyRecord is the stored form of a sandbox API key: its public ID and the
// HMAC-SHA-256 of its secret under the server pepper (ADR 0010).
type KeyRecord struct {
	ID      string
	Sandbox core.TenantID
	MAC     [32]byte
}

// Account is a customer account owned by a sandbox.
type Account struct {
	ID      core.AccountID
	Sandbox core.TenantID
	Label   string
	Opening core.Paise
}

// Step names a ledger entry's protocol step.
type Step string

// Ledger steps, as in api/openapi.yaml LedgerEntry.step.
const (
	StepOpening Step = "opening"
	StepReserve Step = "reserve"
	StepCommit  Step = "commit"
	StepVoid    Step = "void"
	StepCredit  Step = "credit"
)

// Delta is a change to one customer account caused by one posting.
// Available is the signed change to the available balance and Held the
// signed change to funds reserved for in-flight payments.
type Delta struct {
	Txn       core.TxnID
	Step      Step
	Available core.Paise
	Held      core.Paise
	At        time.Time
}

// Entry is one ledger entry of an account, numbered from 1 per account.
type Entry struct {
	Seq          uint64
	Txn          core.TxnID
	Step         Step
	Amount       core.Paise
	BalanceAfter core.Paise
	At           time.Time
}

// Balance is the projected balance of an account.
type Balance struct {
	Available core.Paise
	Held      core.Paise
}

// Payment is the API's record of a payment. Status and Transitions are the
// read model fed by the runtime observer.
type Payment struct {
	ID          core.TxnID
	Sandbox     core.TenantID
	Payer       core.AccountID
	Payee       core.AccountID
	Amount      core.Paise
	Scenario    runtime.Scenario
	CreatedAt   time.Time
	Status      core.PaymentStatus
	Transitions []runtime.Transition
}

// SandboxRepo stores sandboxes with their key and accounts.
type SandboxRepo interface {
	CreateSandbox(ctx context.Context, s Sandbox, k KeyRecord, accts []Account) error
	CountActiveSandboxes(ctx context.Context, origin string, now time.Time) (int, error)
	DeleteExpired(ctx context.Context, now time.Time) (int, error)
}

// KeyRepo finds API keys.
type KeyRepo interface {
	LookupKey(ctx context.Context, id string) (KeyRecord, Sandbox, error)
}

// AccountRepo reads accounts and their projected ledgers. Each method is
// one read, so what it returns comes from one snapshot.
type AccountRepo interface {
	// Accounts returns those of ids that are recorded, in any order.
	Accounts(ctx context.Context, ids []core.AccountID) ([]Account, error)
	// Ledger returns the balance of id, zero if it has none, and up to
	// limit of its entries with Seq below before, newest first. before 0
	// means from the newest.
	Ledger(ctx context.Context, id core.AccountID, before uint64, limit int) (Balance, []Entry, error)
	// SandboxAccounts returns every account of sandbox with its balance,
	// in the order CreateSandbox was given them.
	SandboxAccounts(ctx context.Context, sandbox core.TenantID) ([]AccountBalance, error)
}

// AccountBalance is an account with its projected balance.
type AccountBalance struct {
	Account
	Balance
}

// PaymentRepo reads payments. The read model stores them
// (ChangePayment).
type PaymentRepo interface {
	Payment(ctx context.Context, id core.TxnID) (Payment, error)
	CountPayments(ctx context.Context, sandbox core.TenantID) (int, error)
	// PendingScenarios returns up to limit payments that have a scenario
	// and no outcome yet, oldest first, mapped to their scenario.
	PendingScenarios(ctx context.Context, limit int) (map[core.TxnID]runtime.Scenario, error)
}

// ChangeKind says which part of the read model a Change updates.
type ChangeKind uint8

// Change kinds.
const (
	// ChangeDelta applies Delta to the balance and ledger of Account.
	ChangeDelta ChangeKind = iota + 1
	// ChangeTransition appends Transition to the trail of Txn.
	ChangeTransition
	// ChangeOutcome sets the terminal Status of Txn.
	ChangeOutcome
	// ChangeJournalMark records that the read model reflects every
	// journal record of Bank up to Seq (see Reconciler).
	ChangeJournalMark
	// ChangePayment stores Payment, without its Status and Transitions,
	// unless a payment with its ID exists: the first row wins, so a
	// repeat of the request stores nothing.
	ChangePayment
)

// Change is one update of the read model, derived from one observation or,
// by the Reconciler, from the journal. Only the fields of its Kind are
// used.
type Change struct {
	Kind       ChangeKind
	Account    core.AccountID
	Delta      Delta
	Txn        core.TxnID
	Transition runtime.Transition
	Status     core.PaymentStatus
	Bank       core.NodeID
	Seq        uint64
	Payment    *Payment
}

// DeltaChange returns the Change that applies d to acct.
func DeltaChange(acct core.AccountID, d Delta) Change {
	return Change{Kind: ChangeDelta, Account: acct, Delta: d, Txn: d.Txn}
}

// TransitionChange returns the Change that appends t to the trail of txn.
func TransitionChange(txn core.TxnID, t runtime.Transition) Change {
	return Change{Kind: ChangeTransition, Txn: txn, Transition: t}
}

// OutcomeChange returns the Change that sets the outcome of txn.
func OutcomeChange(txn core.TxnID, st core.PaymentStatus) Change {
	return Change{Kind: ChangeOutcome, Txn: txn, Status: st}
}

// PaymentChange returns the Change that stores p unless a payment with
// its ID exists.
func PaymentChange(p *Payment) Change {
	return Change{Kind: ChangePayment, Txn: p.ID, Payment: p}
}

// JournalMarkChange returns the Change that records that the read model
// reflects the journal of bank up to seq.
func JournalMarkChange(bank core.NodeID, seq uint64) Change {
	return Change{Kind: ChangeJournalMark, Bank: bank, Seq: seq}
}

// ReadModel is written by the Projector from runtime observations. Every
// change is independent of the order in which the API creates the records
// it refers to.
type ReadModel interface {
	// Apply applies changes in order, all or none. The Projector passes
	// every change it has queued at once, so that one durable write covers
	// many observations. A delta whose account already has an entry for
	// the same transaction and step changes nothing, so a posting applied
	// twice, once observed and once replayed from the journal, counts
	// once. A delta of an account that no sandbox holds changes nothing
	// either: the API records every account before its bank opens it, so
	// such an account belonged to a sandbox that expired, whose rows were
	// deleted on purpose and must not come back with a late posting.
	Apply(ctx context.Context, changes []Change) error
	// PayerOf returns the payer of a payment created through the API.
	PayerOf(ctx context.Context, txn core.TxnID) (core.AccountID, error)
}

// RepairModel is the read model as the Reconciler sees it: what it needs
// to compare the read model with the actors' storage.
type RepairModel interface {
	ReadModel
	// JournalMark returns the journal sequence number of bank up to which
	// the read model reflects the journal, 0 if none.
	JournalMark(ctx context.Context, bank core.NodeID) (uint64, error)
	// UnsettledPayments maps every stored payment whose trail may still
	// grow to what the read model holds of it: a payment without an
	// outcome, and one whose outcome is decided but whose last transition
	// is not a terminal state (a completed payment at CREDIT_POSTED).
	UnsettledPayments(ctx context.Context) (map[core.TxnID]Unsettled, error)
}

// Unsettled is what the read model holds of a payment whose trail may
// still grow.
type Unsettled struct {
	// Last is the state of its last transition, core.SwitchNone if it has
	// none.
	Last core.SwitchState
	// HasOutcome reports that the read model holds its outcome.
	HasOutcome bool
}

// Pinger checks that the database is reachable.
type Pinger interface {
	Ping(ctx context.Context) error
}
