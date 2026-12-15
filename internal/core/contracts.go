package core

import "github.com/shAsh-cy/switchyard/internal/core/mutation"

// TimerKind names what a timer is for. Values are part of the trace format.
type TimerKind uint8

// Timer kinds.
const (
	TimerNone TimerKind = 0
	// TimerRetry re-sends the outstanding outbound request of a transaction.
	TimerRetry TimerKind = 1
	// TimerReserveDeadline moves INITIATED to REVERSAL_PENDING at the switch.
	TimerReserveDeadline TimerKind = 2
	// TimerCreditDeadline moves DEBIT_RESERVED to CREDIT_UNCERTAIN at the switch.
	TimerCreditDeadline TimerKind = 3
	// TimerClientDeadline makes the PSP report PENDING to its client.
	TimerClientDeadline TimerKind = 4
	// TimerStatusPoll makes the PSP query the switch for a non-terminal payment.
	TimerStatusPoll TimerKind = 5
	// TimerPrune makes an actor prune the settled records whose retention
	// window has passed. Its Txn is zero.
	TimerPrune TimerKind = 6
)

// IsDeadline reports whether k is a deadline: the reserve, credit, or
// client deadline. An actor observes a deadline that no longer applies as
// an Ignored event (IgnoredTimer). It drops a retry or poll timer that no
// longer applies without one, because those fire once per backoff interval.
func (k TimerKind) IsDeadline() bool {
	return k == TimerReserveDeadline || k == TimerCreditDeadline || k == TimerClientDeadline
}

// Timer identifies a pending wake-up. Timers are not cancellable: an actor
// that receives a timer it no longer needs ignores it. Timers do not survive a
// crash; an actor re-arms what it needs in Recover.
type Timer struct {
	Txn  TxnID
	Kind TimerKind
}

// Clock is a node's local clock. Now may jump backwards or forwards and may
// drift; protocol safety must not depend on it (rule R4).
type Clock interface {
	// Now returns the current local time.
	Now() Time
	// Arm schedules t to be delivered to the actor's Fire method once at
	// least d has elapsed on this clock.
	Arm(d Duration, t Timer)
}

// Rand is a source of uniformly distributed bits, used for retry jitter.
// Implementations in the simulator are seeded and deterministic.
type Rand interface {
	Uint64() uint64
}

// Network sends a message towards m.To. Delivery is not guaranteed: the
// message may be lost, duplicated, delayed, or reordered. Send copies m, so
// the caller may reuse it.
type Network interface {
	Send(m *Message)
}

// IDSource allocates transaction identifiers that are unique for the lifetime
// of a deployment, including across PSP restarts.
type IDSource interface {
	NextTxn() TxnID
}

// Authenticator seals and verifies messages per link. The simulator's check
// mode uses a no-op; the server uses HMAC-SHA-256 with a key per link. There
// is no timestamp window: replays are harmless because every handler is
// idempotent, and a window would make liveness depend on clocks.
type Authenticator interface {
	// Seal sets m.Tag for the link m.From -> m.To.
	Seal(m *Message)
	// Verify returns ErrAuth if m.Tag is not valid for m.From -> m.To.
	Verify(m *Message) error
}

// Actor is one protocol participant. The environment calls its methods
// strictly serially. Each call reads state, decides, commits state and outbox
// atomically through Storage.Update, and only then sends messages. If
// Storage.Update fails, the method returns the error without sending
// anything, and the environment discards the actor and constructs a new one
// from the same storage (a restart).
type Actor interface {
	// Recover rebuilds in-memory state from storage, re-arms timers, and
	// re-sends every unanswered outbox request. It is called once after
	// construction, before any Handle or Fire.
	Recover() error
	// Handle processes one delivered message.
	Handle(m *Message) error
	// Fire processes one timer.
	Fire(t Timer) error
}

// Env is everything an actor receives from its environment. It is assembled
// in cmd/ and passed to the actor's constructor.
type Env struct {
	Node     NodeID
	Clock    Clock
	Rand     Rand
	Net      Network
	Store    Storage
	Observer Observer
	IDs      IDSource // used by the PSP only
	Auth     Authenticator
	Mut      mutation.Set
	Config   Config
	Genesis  Genesis // used by banks only
	// Banks is the number of banks in the deployment. Bank i is BankNode(i).
	// The switch fails a payment whose payer or payee bank is out of range.
	Banks int
}

// Factory constructs an actor for env. The simulator calls it at start and on
// every restart.
type Factory func(env Env) (Actor, error)

// Config holds every protocol timeout. All are local-clock durations. They
// affect liveness only.
type Config struct {
	// ReserveDeadline bounds how long the switch waits for RESERVED or DECLINED.
	ReserveDeadline Duration
	// CreditDeadline bounds how long the switch waits for CREDITED or DECLINED.
	CreditDeadline Duration
	// RetryBase is the first retry interval for an unanswered request.
	RetryBase Duration
	// RetryCap caps the exponential retry interval.
	RetryCap Duration
	// ClientDeadline is how long the PSP waits before reporting PENDING.
	ClientDeadline Duration
	// PollBase is the first Status poll interval at the PSP.
	PollBase Duration
	// PollCap caps the Status poll interval.
	PollCap Duration
	// Retention is how long an actor keeps a settled record after the last
	// message about it before pruning it. Zero keeps every record forever.
	// Unlike every other field, it bounds safety, not only liveness: it
	// must exceed the longest silence of a sender plus the longest time a
	// message spends in flight (docs/adr/0023-prune-settled-records.md).
	Retention Duration
}

// Default timeouts, documented in docs/PROTOCOL.md §Timeouts.
const (
	DefaultReserveDeadline = 2 * Second
	DefaultCreditDeadline  = 2 * Second
	DefaultRetryBase       = 50 * Millisecond
	DefaultRetryCap        = 1 * Second
	DefaultClientDeadline  = 3 * Second
	DefaultPollBase        = 100 * Millisecond
	DefaultPollCap         = 2 * Second
)

// DefaultConfig returns the timeouts used by the simulator and the sandbox
// unless overridden. It keeps every record (Retention is zero).
func DefaultConfig() Config {
	return Config{
		ReserveDeadline: DefaultReserveDeadline,
		CreditDeadline:  DefaultCreditDeadline,
		RetryBase:       DefaultRetryBase,
		RetryCap:        DefaultRetryCap,
		ClientDeadline:  DefaultClientDeadline,
		PollBase:        DefaultPollBase,
		PollCap:         DefaultPollCap,
	}
}

// AccountSpec is one customer account and its opening balance.
type AccountSpec struct {
	ID      AccountID
	Opening Paise
}

// Genesis lists the customer accounts that exist at the start of a run. A bank
// posts the opening balances of its own accounts from its funding account the
// first time it recovers from empty storage.
type Genesis struct {
	Accounts []AccountSpec
}

// InvariantID names an invariant from docs/INVARIANTS.md.
type InvariantID uint8

// Invariants. Values are part of the trace format.
const (
	InvNone InvariantID = 0
	InvI1   InvariantID = 1  // double entry
	InvI2   InvariantID = 2  // no double apply
	InvI3   InvariantID = 3  // atomicity
	InvI4   InvariantID = 4  // no overdraft
	InvI5   InvariantID = 5  // stable outcomes
	InvI6   InvariantID = 6  // idempotency
	InvI7   InvariantID = 7  // conservation at quiescence
	InvI8   InvariantID = 8  // terminality at quiescence
	InvI9   InvariantID = 9  // outcome agreement
	InvI10  InvariantID = 10 // tenant isolation
	InvI11  InvariantID = 11 // reply stability
)

// Violation describes a broken invariant. Detail is a plain-language sentence
// for humans; it is built only when a violation occurs, never on the hot path.
type Violation struct {
	Invariant InvariantID
	Seq       uint64 // trace sequence number of the event that exposed it
	Time      Time   // virtual time of that event
	Node      NodeID
	Txn       TxnID
	Amount    Paise // money created or destroyed, if applicable
	Detail    string
}
