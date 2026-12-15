package core

// NodeID identifies an actor. The layout is fixed so that traces and the UI
// can name lanes without extra metadata: 0 is the client (the workload in the
// simulator, the HTTP API in the server), 1 the PSP, 2 the switch, and banks
// start at FirstBank.
type NodeID uint8

// Fixed node identities.
const (
	NodeClient NodeID = 0
	NodePSP    NodeID = 1
	NodeSwitch NodeID = 2
	FirstBank  NodeID = 3
	// MaxNodes bounds the number of nodes in one deployment or simulation.
	MaxNodes = 16
)

// BankNode returns the NodeID of the i-th bank, counting from zero.
func BankNode(i int) NodeID { return FirstBank + NodeID(i) }

// IsBank reports whether n is a bank node.
func (n NodeID) IsBank() bool { return n >= FirstBank && n < MaxNodes }

// TxnID identifies one payment end to end. The PSP allocates it from an
// IDSource. In the simulator TxnIDs are dense small integers starting at 1,
// which lets checkers index slices instead of maps.
type TxnID uint64

// Step names the protocol step a request belongs to. A request's MsgID is a
// pure function of (TxnID, Step), so a retry is byte-for-byte the same message
// and receivers can deduplicate it.
type Step uint8

// Protocol steps. Values are part of the trace format; do not renumber.
const (
	StepNone    Step = 0
	StepPay     Step = 1
	StepReserve Step = 2
	StepCredit  Step = 3
	StepCommit  Step = 4
	StepVoid    Step = 5
	StepCancel  Step = 6
	StepStatus  Step = 7
	// StepNotify marks the switch's unsolicited terminal StatusReply to the
	// PSP (ADR 0016). It is not a request: nothing answers it.
	StepNotify Step = 8
)

// MsgID identifies a request. Replies carry the MsgID of their request.
type MsgID uint64

// stepBits is the number of low bits of a MsgID that hold the Step.
const stepBits = 8

// MsgIDFor derives the MsgID of the request for step of txn.
func MsgIDFor(txn TxnID, step Step) MsgID {
	return MsgID(uint64(txn)<<stepBits | uint64(step))
}

// Txn returns the transaction a MsgID belongs to.
func (m MsgID) Txn() TxnID { return TxnID(uint64(m) >> stepBits) }

// Step returns the protocol step a MsgID belongs to.
func (m MsgID) Step() Step { return Step(uint64(m) & (1<<stepBits - 1)) }

// AccountID identifies a ledger account. The top 8 bits hold the owning bank's
// NodeID, the low 56 bits the account number within that bank. Account numbers
// below FirstCustomerAccount are reserved for system accounts.
type AccountID uint64

// accountBankShift positions the bank NodeID inside an AccountID.
const accountBankShift = 56

// Reserved system account numbers inside every bank.
const (
	AcctFunding    uint64 = 1 // opening balances are posted from here; its balance is minus the initial total
	AcctHolds      uint64 = 2 // reserved but not yet committed or voided payer funds
	AcctPayable    uint64 = 3 // settlement owed to other banks (or to itself, for intra-bank payments)
	AcctReceivable uint64 = 4 // settlement owed by other banks; credits to payees are posted from here
	// FirstCustomerAccount is the lowest customer account number.
	FirstCustomerAccount uint64 = 16
)

// AccountKind classifies an account by its reserved number.
type AccountKind uint8

// Account kinds.
const (
	KindCustomer AccountKind = iota
	KindFunding
	KindHolds
	KindPayable
	KindReceivable
	KindReserved // any other number below FirstCustomerAccount
)

// NewAccountID builds an AccountID from a bank and an account number.
func NewAccountID(bank NodeID, number uint64) AccountID {
	const numberMask = 1<<accountBankShift - 1
	return AccountID(uint64(bank)<<accountBankShift | number&numberMask)
}

// Bank returns the bank that holds the account.
func (a AccountID) Bank() NodeID { return NodeID(uint64(a) >> accountBankShift) }

// Number returns the account number within its bank.
func (a AccountID) Number() uint64 { return uint64(a) & (1<<accountBankShift - 1) }

// Kind classifies the account.
func (a AccountID) Kind() AccountKind {
	switch a.Number() {
	case AcctFunding:
		return KindFunding
	case AcctHolds:
		return KindHolds
	case AcctPayable:
		return KindPayable
	case AcctReceivable:
		return KindReceivable
	}
	if a.Number() < FirstCustomerAccount {
		return KindReserved
	}
	return KindCustomer
}

// NonNegative reports whether a's balance must never go below zero: a
// customer or holds account. The ledger refuses a posting that would break
// it, and I4 checks it.
func (a AccountID) NonNegative() bool {
	switch a.Kind() {
	case KindCustomer, KindHolds:
		return true
	case KindFunding, KindPayable, KindReceivable, KindReserved:
	}
	return false
}

// IdemKey is a client idempotency key as seen by the PSP. The sandbox API maps
// (API key id, Idempotency-Key header) to an IdemKey by truncating a SHA-256
// digest; the API keeps the full key and rejects a truncation collision.
type IdemKey uint64

// Fingerprint is a digest of a canonical client request body. Two requests with
// the same IdemKey must have the same Fingerprint, or the second is rejected.
type Fingerprint uint64

// TenantID scopes accounts and payments to one sandbox. Banks record the
// tenant of every account and refuse a reserve or credit whose message tenant
// differs from the account's (defence in depth behind the API's own check).
// The simulator uses tenant 0 throughout.
type TenantID uint64
