package core

import "errors"

// Sentinel errors. Wrap them with context and inspect them with errors.Is.
var (
	// ErrOverflow reports a Paise operation that would overflow int64.
	ErrOverflow = errors.New("core: amount overflow")
	// ErrInsufficientFunds reports a reserve larger than the available balance.
	ErrInsufficientFunds = errors.New("core: insufficient funds")
	// ErrUnknownAccount reports an account that does not exist at the bank.
	ErrUnknownAccount = errors.New("core: unknown account")
	// ErrUnbalanced reports a ledger posting set whose amounts do not sum to zero.
	ErrUnbalanced = errors.New("core: unbalanced posting")
	// ErrCodec reports a malformed binary message or record.
	ErrCodec = errors.New("core: malformed encoding")
	// ErrAuth reports a message whose authentication tag does not verify.
	ErrAuth = errors.New("core: message authentication failed")
	// ErrCrashed is returned by Storage.Update when the node crashed during the
	// commit (simulated) or the commit's outcome is unknown (real). The caller
	// must not emit any effect of the step and must treat itself as restarted.
	ErrCrashed = errors.New("core: node crashed during commit")
	// ErrCorrupt reports storage contents that fail validation on recovery,
	// other than a torn final record, which recovery discards silently.
	ErrCorrupt = errors.New("core: storage corrupt")
	// ErrIdemMismatch reports reuse of an idempotency key with a different
	// request fingerprint.
	ErrIdemMismatch = errors.New("core: idempotency key reused with a different request")
)
