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

// IdemRecord is an idempotency record: a client's Idempotency-Key scoped to
// its API key, the SHA-256 fingerprint of the canonical request body, and
// the stored response once the request has finished.
type IdemRecord struct {
	KeyID       string
	Key         string
	Hash        core.IdemKey
	Fingerprint [32]byte
	LockedUntil time.Time
	Response    *StoredResponse
}

// StoredResponse is the response replayed for a repeated request.
type StoredResponse struct {
	Status int
	Body   []byte
}

// BeginOutcome says what Begin found.
type BeginOutcome uint8

// Begin outcomes.
const (
	// BeginAcquired: the caller holds the record and must Complete or
	// Release it.
	BeginAcquired BeginOutcome = iota + 1
	// BeginReplay: the request finished; the record holds its response.
	BeginReplay
	// BeginMismatch: the key was used with a different body.
	BeginMismatch
	// BeginInFlight: another request with the key holds the record until
	// its LockedUntil.
	BeginInFlight
	// BeginCollision: another API key's request has the same 64-bit hash.
	BeginCollision
)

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

// AccountRepo reads accounts and their projected ledgers.
type AccountRepo interface {
	Account(ctx context.Context, id core.AccountID) (Account, error)
	Balance(ctx context.Context, id core.AccountID) (Balance, error)
	// Entries returns up to limit entries with Seq below before, newest
	// first. before 0 means from the newest.
	Entries(ctx context.Context, id core.AccountID, before uint64, limit int) ([]Entry, error)
}

// PaymentRepo stores payments.
type PaymentRepo interface {
	// CreatePayment stores p, or does nothing if a payment with its ID
	// exists.
	CreatePayment(ctx context.Context, p Payment) error
	Payment(ctx context.Context, id core.TxnID) (Payment, error)
	CountPayments(ctx context.Context, sandbox core.TenantID) (int, error)
	// PendingScenarios returns up to limit payments that have a scenario
	// and no outcome yet, oldest first, mapped to their scenario.
	PendingScenarios(ctx context.Context, limit int) (map[core.TxnID]runtime.Scenario, error)
}

// IdempotencyRepo stores idempotency records.
type IdempotencyRepo interface {
	// Begin returns BeginAcquired after inserting rec, or after taking over
	// a record without a response whose lock has expired; otherwise it
	// returns the existing record and why it cannot be acquired.
	Begin(ctx context.Context, rec IdemRecord, now time.Time) (IdemRecord, BeginOutcome, error)
	Complete(ctx context.Context, keyID, key string, resp StoredResponse) error
	Release(ctx context.Context, keyID, key string) error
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
)

// Change is one update of the read model, derived from one observation.
// Only the fields of its Kind are used.
type Change struct {
	Kind       ChangeKind
	Account    core.AccountID
	Delta      Delta
	Txn        core.TxnID
	Transition runtime.Transition
	Status     core.PaymentStatus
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

// ReadModel is written by the Projector from runtime observations. Every
// change is independent of the order in which the API creates the records
// it refers to.
type ReadModel interface {
	// Apply applies changes in order, all or none. The Projector passes
	// every change it has queued at once, so that one durable write covers
	// many observations.
	Apply(ctx context.Context, changes []Change) error
	// PayerOf returns the payer of a payment created through the API.
	PayerOf(ctx context.Context, txn core.TxnID) (core.AccountID, error)
}

// Pinger checks that the database is reachable.
type Pinger interface {
	Ping(ctx context.Context) error
}
