package core

import "strconv"

// Human-readable names for every enum. Tables are indexed by value, so lookup
// is allocation-free. tools/gents reads these tables to generate the
// TypeScript constants, so a name is written exactly once.

// nameTable maps an 8-bit enum value to its name.
type nameTable [256]string

func (t *nameTable) name(v uint8) string {
	if s := t[v]; s != "" {
		return s
	}
	return "UNKNOWN"
}

var msgKindNames = nameTable{
	MsgClientPay: "ClientPay", MsgClientStatus: "ClientStatus", MsgClientReply: "ClientReply",
	MsgPay: "Pay", MsgStatus: "Status", MsgStatusReply: "StatusReply",
	MsgDebitReserve: "DebitReserve", MsgReserveReply: "ReserveReply",
	MsgDebitCommit: "DebitCommit", MsgCommitReply: "CommitReply",
	MsgDebitVoid: "DebitVoid", MsgVoidReply: "VoidReply",
	MsgCredit: "Credit", MsgCreditReply: "CreditReply",
	MsgCreditCancel: "CreditCancel", MsgCancelReply: "CancelReply",
	MsgOpenAccount: "OpenAccount", MsgOpenReply: "OpenReply",
}

var resultNames = nameTable{
	ResultNone: "NONE", ResultReserved: "RESERVED", ResultDeclined: "DECLINED",
	ResultCommitted: "COMMITTED", ResultVoided: "VOIDED", ResultCredited: "CREDITED",
	ResultCancelled: "CANCELLED", ResultAlreadyCredited: "ALREADY_CREDITED",
	ResultOpened: "OPENED",
}

var reasonNames = nameTable{
	ReasonNone: "NONE", ReasonInsufficientFunds: "INSUFFICIENT_FUNDS",
	ReasonUnknownAccount: "UNKNOWN_ACCOUNT", ReasonTombstoned: "TOMBSTONED",
	ReasonInvalid: "INVALID", ReasonIdemMismatch: "IDEMPOTENCY_MISMATCH",
}

var stateNames = nameTable{
	0:                          "NONE",
	StateCode(SwitchInitiated): "INITIATED", StateCode(SwitchDebitReserved): "DEBIT_RESERVED",
	StateCode(SwitchCreditPosted): "CREDIT_POSTED", StateCode(SwitchCreditUncertain): "CREDIT_UNCERTAIN",
	StateCode(SwitchReversalPending): "REVERSAL_PENDING", StateCode(SwitchCompleted): "COMPLETED",
	StateCode(SwitchFailed): "FAILED", StateCode(SwitchReversed): "REVERSED",
	StateCode(DebitReserved): "DEBIT_RESERVED", StateCode(DebitDeclined): "DEBIT_DECLINED",
	StateCode(DebitCommitted): "DEBIT_COMMITTED", StateCode(DebitVoided): "DEBIT_VOIDED",
	StateCode(DebitTombstone): "DEBIT_TOMBSTONE",
	StateCode(CreditApplied):  "CREDIT_APPLIED", StateCode(CreditDeclined): "CREDIT_DECLINED",
	StateCode(CreditCancelled): "CREDIT_CANCELLED",
	StateCode(PSPSubmitted):    "PSP_SUBMITTED", StateCode(PSPPending): "PSP_PENDING",
	StateCode(PSPCompleted): "PSP_COMPLETED", StateCode(PSPFailed): "PSP_FAILED",
	StateCode(PSPReversed): "PSP_REVERSED",
}

var statusNames = nameTable{
	StatusUnknown: "UNKNOWN", StatusPending: "PENDING", StatusCompleted: "COMPLETED",
	StatusFailed: "FAILED", StatusReversed: "REVERSED", StatusRejected: "REJECTED",
}

var eventKindNames = nameTable{
	EvNone: "None", EvTransition: "Transition", EvPosting: "Posting", EvIgnored: "Ignored", EvPrune: "Prune",
	EvSend: "Send", EvDeliver: "Deliver", EvDrop: "Drop", EvTimer: "Timer",
	EvCrash: "Crash", EvRestart: "Restart", EvPartition: "Partition", EvHeal: "Heal",
	EvClockJump: "ClockJump", EvPhase: "Phase", EvViolation: "Violation", EvEnd: "End",
}

var invariantNames = nameTable{
	InvNone: "none", InvI1: "I1 double entry", InvI2: "I2 no double apply",
	InvI3: "I3 atomicity", InvI4: "I4 no overdraft", InvI5: "I5 stable outcomes",
	InvI6: "I6 idempotency", InvI7: "I7 conservation", InvI8: "I8 terminality",
	InvI9: "I9 outcome agreement", InvI10: "I10 tenant isolation",
	InvI11: "I11 reply stability",
}

var timerNames = nameTable{
	TimerNone: "None", TimerRetry: "Retry", TimerReserveDeadline: "ReserveDeadline",
	TimerCreditDeadline: "CreditDeadline", TimerClientDeadline: "ClientDeadline",
	TimerStatusPoll: "StatusPoll", TimerPrune: "Prune",
}

var phaseNames = nameTable{
	PhaseFault: "fault", PhaseHeal: "heal", PhaseQuiesce: "quiesce", PhaseAudit: "audit",
}

var nodeNames = nameTable{NodeClient: "client", NodePSP: "psp", NodeSwitch: "switch"}

// String returns the message kind name.
func (k MsgKind) String() string { return msgKindNames.name(uint8(k)) }

// String returns the result name.
func (r Result) String() string { return resultNames.name(uint8(r)) }

// String returns the reason name.
func (r Reason) String() string { return reasonNames.name(uint8(r)) }

// String returns the state name.
func (s StateCode) String() string { return stateNames.name(uint8(s)) }

// String returns the switch state name.
func (s SwitchState) String() string { return stateNames.name(uint8(s)) }

// String returns the debit state name.
func (s DebitState) String() string { return stateNames.name(uint8(s)) }

// String returns the credit state name.
func (s CreditState) String() string { return stateNames.name(uint8(s)) }

// String returns the PSP state name.
func (s PSPState) String() string { return stateNames.name(uint8(s)) }

// String returns the status name.
func (st PaymentStatus) String() string { return statusNames.name(uint8(st)) }

// String returns the event kind name.
func (k EventKind) String() string { return eventKindNames.name(uint8(k)) }

// String returns the invariant's short description, for example "I3 atomicity".
func (i InvariantID) String() string { return invariantNames.name(uint8(i)) }

// String returns the timer kind name.
func (k TimerKind) String() string { return timerNames.name(uint8(k)) }

// String returns the phase name.
func (p Phase) String() string { return phaseNames.name(uint8(p)) }

// String returns "client", "psp", "switch", or "bank<N>" counting from 1.
func (n NodeID) String() string {
	if n.IsBank() {
		return "bank" + strconv.Itoa(int(n-FirstBank)+1)
	}
	return nodeNames.name(uint8(n))
}
