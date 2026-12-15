package core

// StateCode is the raw value of any protocol state. Each state machine uses a
// disjoint numeric range so that a single byte in a trace record identifies
// both the machine and the state. Values are part of the trace format and are
// exported to TypeScript by tools/gents; do not renumber.
type StateCode uint8

// SwitchState is the switch's per-transaction state (docs/PROTOCOL.md §3).
type SwitchState uint8

// Switch states, range 1..15.
const (
	SwitchNone            SwitchState = 0
	SwitchInitiated       SwitchState = 1
	SwitchDebitReserved   SwitchState = 2
	SwitchCreditPosted    SwitchState = 3
	SwitchCreditUncertain SwitchState = 4
	SwitchReversalPending SwitchState = 5
	SwitchCompleted       SwitchState = 6
	SwitchFailed          SwitchState = 7
	SwitchReversed        SwitchState = 8
)

// Terminal reports whether s is COMPLETED, FAILED, or REVERSED.
func (s SwitchState) Terminal() bool {
	return s == SwitchCompleted || s == SwitchFailed || s == SwitchReversed
}

// Code returns the trace code of s.
func (s SwitchState) Code() StateCode { return StateCode(s) }

// Status maps a switch state to the status reported to the PSP. It is
// terminal once the outcome is decided: in a terminal state, and in
// CREDIT_POSTED, whose only exit is COMPLETED (the credit is applied and the
// debit is reserved, so the commit cannot be refused). The switch reports
// COMPLETED there, one bank commit and one switch commit before the
// terminal state (docs/adr/0024-report-completion-at-credit-posted.md).
func (s SwitchState) Status() PaymentStatus {
	switch s {
	case SwitchCompleted, SwitchCreditPosted:
		return StatusCompleted
	case SwitchFailed:
		return StatusFailed
	case SwitchReversed:
		return StatusReversed
	case SwitchNone:
		return StatusUnknown
	case SwitchInitiated, SwitchDebitReserved, SwitchCreditUncertain, SwitchReversalPending:
		return StatusPending
	}
	return StatusUnknown
}

// Decided reports whether the outcome of a payment in s is decided: its
// reported status (Status) is terminal. That holds in the terminal states
// and in CREDIT_POSTED. A decided status never changes (I5).
func (s SwitchState) Decided() bool { return s.Status().Terminal() }

// DebitState is a remitter bank's per-transaction debit-side state.
type DebitState uint8

// Debit states, range 16..31.
const (
	DebitNone      DebitState = 0
	DebitReserved  DebitState = 16
	DebitDeclined  DebitState = 17
	DebitCommitted DebitState = 18
	DebitVoided    DebitState = 19
	// DebitTombstone records a void for a transaction the bank never reserved,
	// so a late DebitReserve is refused.
	DebitTombstone DebitState = 20
)

// Code returns the trace code of s.
func (s DebitState) Code() StateCode { return StateCode(s) }

// CreditState is a beneficiary bank's per-transaction credit-side state.
type CreditState uint8

// Credit states, range 32..47.
const (
	CreditNone     CreditState = 0
	CreditApplied  CreditState = 32
	CreditDeclined CreditState = 33
	// CreditCancelled records a cancel for a transaction the bank never
	// credited (a tombstone), so a late Credit is refused.
	CreditCancelled CreditState = 34
)

// Code returns the trace code of s.
func (s CreditState) Code() StateCode { return StateCode(s) }

// PSPState is the PSP's per-request state.
type PSPState uint8

// PSP states, range 48..63.
const (
	PSPNone PSPState = 0
	// PSPSubmitted: Pay sent, client deadline not yet passed.
	PSPSubmitted PSPState = 48
	// PSPPending: client deadline passed, PENDING reported, polling Status.
	PSPPending   PSPState = 49
	PSPCompleted PSPState = 50
	PSPFailed    PSPState = 51
	PSPReversed  PSPState = 52
)

// Code returns the trace code of s.
func (s PSPState) Code() StateCode { return StateCode(s) }

// Terminal reports whether the PSP holds a terminal status from the switch.
func (s PSPState) Terminal() bool {
	return s == PSPCompleted || s == PSPFailed || s == PSPReversed
}

// Status maps a PSP state to the status the PSP reports to its client: the
// terminal status it holds, PENDING while the payment is in flight, and
// UNKNOWN for a key without a record (PSP_NONE).
func (s PSPState) Status() PaymentStatus {
	switch s {
	case PSPCompleted:
		return StatusCompleted
	case PSPFailed:
		return StatusFailed
	case PSPReversed:
		return StatusReversed
	case PSPSubmitted, PSPPending:
		return StatusPending
	case PSPNone:
	}
	return StatusUnknown
}

// PaymentStatus is the status reported to clients and exchanged between the
// PSP and the switch.
type PaymentStatus uint8

// Payment statuses.
const (
	StatusUnknown   PaymentStatus = 0
	StatusPending   PaymentStatus = 1
	StatusCompleted PaymentStatus = 2
	StatusFailed    PaymentStatus = 3
	StatusReversed  PaymentStatus = 4
	// StatusRejected answers a ClientPay whose idempotency key was already
	// used with a different fingerprint. No transaction is created.
	StatusRejected PaymentStatus = 5
)

// Terminal reports whether st is COMPLETED, FAILED, or REVERSED.
func (st PaymentStatus) Terminal() bool {
	return st == StatusCompleted || st == StatusFailed || st == StatusReversed
}
