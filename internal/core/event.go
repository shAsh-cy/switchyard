package core

// EventKind classifies an observed event. Values are part of the trace format
// and are exported to TypeScript by tools/gents; do not renumber.
type EventKind uint8

// Event kinds. Core emits Transition, Posting, Ignored, and Prune. The environment
// (simulator or runtime) emits the rest.
const (
	EvNone EventKind = 0

	// Emitted by core actors.
	EvTransition EventKind = 1 // Node changed Txn from StateFrom to StateTo
	EvPosting    EventKind = 2 // Node posted Amount from Account to Account2 for Txn; Msg is the step's request kind
	EvIgnored    EventKind = 3 // Node ignored a stale, fenced, or unauthenticated message (Msg and MsgID identify it) or a stale deadline (see IgnoredTimer)
	EvPrune      EventKind = 4 // Node pruned its settled record of Txn, which held StateTo (a bank: debit state in StateFrom, credit state in StateTo)

	// Emitted by the environment.
	EvSend      EventKind = 10 // Node sent message MsgID of kind Msg to Peer
	EvDeliver   EventKind = 11 // message delivered to Node from Peer; Flags may mark it duplicated or delayed
	EvDrop      EventKind = 12 // network dropped a message (loss, partition, or receiver down)
	EvTimer     EventKind = 13 // timer of kind Timer fired at Node for Txn
	EvCrash     EventKind = 14 // Node crashed; Flags may mark a torn write or a mid-step crash
	EvRestart   EventKind = 15 // Node restarted and recovered
	EvPartition EventKind = 16 // link Node->Peer cut (Flags marks asymmetric)
	EvHeal      EventKind = 17 // link Node->Peer restored
	EvClockJump EventKind = 18 // Node's clock jumped by Amount nanoseconds (may be negative)
	EvPhase     EventKind = 19 // run phase changed to Phase in Result
	EvViolation EventKind = 20 // invariant Invariant (in Result) violated
	EvEnd       EventKind = 21 // end of run; Account holds the final state hash
)

// Event flags.
const (
	FlagDuplicate  uint8 = 1 << 0 // delivery of a network duplicate
	FlagDelayed    uint8 = 1 << 1 // delivery delayed beyond the link's base latency
	FlagReordered  uint8 = 1 << 2 // delivered after a message sent later on the same link
	FlagTorn       uint8 = 1 << 3 // crash tore the last storage record
	FlagMidStep    uint8 = 1 << 4 // crash happened inside a step, before its commit
	FlagAsymmetric uint8 = 1 << 5 // partition affects one direction only
)

// Phase is a simulator run phase.
type Phase uint8

// Run phases.
const (
	PhaseFault   Phase = 1 // workload and faults
	PhaseHeal    Phase = 2 // partitions healed, nodes restarted, loss off
	PhaseQuiesce Phase = 3 // waiting for every payment to become terminal
	PhaseAudit   Phase = 4 // final full-scan audit
)

// Event is the single record type observed by checkers, the trace recorder,
// and the production audit trail. It is a flat value type passed by pointer;
// observers must copy what they keep. Field use per kind is documented on
// the EventKind constants and in docs/TRACE_FORMAT.md.
//
// Seq, Time, and Cause are stamped by the environment, not by core: Seq is
// the 1-based position in the run, Time the global virtual time, and Cause
// the Seq of the event whose handling produced this one (0 for roots).
type Event struct {
	Seq       uint64
	Time      Time
	Cause     uint64
	Txn       TxnID
	MsgID     MsgID
	Amount    Paise
	Account   AccountID
	Account2  AccountID
	Kind      EventKind
	Node      NodeID
	Peer      NodeID
	Msg       MsgKind
	StateFrom StateCode
	StateTo   StateCode
	Result    Result // for EvViolation: InvariantID; for EvPhase: Phase; for EvTimer: TimerKind
	Flags     uint8
}

// SetMessage fills the message fields of a Send, Deliver, or Drop event
// from m (docs/TRACE_FORMAT.md): the message's kind, msg_id, transaction,
// amount, and result, its reason in StateFrom and its status in StateTo,
// and in Account and Account2 the idempotency key and fingerprint of a
// client message or the payer and payee of any other. The accessors below
// read the fields back.
func (e *Event) SetMessage(m *Message) {
	e.Msg = m.Kind
	e.MsgID = m.ID
	e.Txn = m.Txn
	e.Amount = m.Amount
	e.StateFrom = StateCode(m.Reason)
	e.StateTo = StateCode(m.Status)
	e.Result = m.Result
	if m.Kind.IsClient() {
		e.Account = AccountID(m.Key)
		e.Account2 = AccountID(m.Fingerprint)
	} else {
		e.Account = m.Payer
		e.Account2 = m.Payee
	}
}

// MsgReason returns the reason of a message event (see SetMessage).
func (e *Event) MsgReason() Reason { return Reason(e.StateFrom) }

// MsgStatus returns the payment status of a message event.
func (e *Event) MsgStatus() PaymentStatus { return PaymentStatus(e.StateTo) }

// MsgKey returns the idempotency key of a client message event.
func (e *Event) MsgKey() IdemKey { return IdemKey(e.Account) }

// MsgFingerprint returns the fingerprint of a client message event.
func (e *Event) MsgFingerprint() Fingerprint { return Fingerprint(e.Account2) }

// Observer receives events. Core reports through it and never knows which
// observers are attached. Implementations must not retain e.
type Observer interface {
	Observe(e *Event)
}

// IgnoredMessage returns the Ignored event of an actor at node for a
// message m that it does not act on: Peer is the sender, and the event
// carries m's transaction, msg_id, kind, and result.
func IgnoredMessage(node NodeID, m *Message) Event {
	return Event{Kind: EvIgnored, Node: node, Peer: m.From, Txn: m.Txn, MsgID: m.ID, Msg: m.Kind, Result: m.Result}
}

// IgnoredTimer returns the Ignored event of an actor at node for a deadline
// timer that no longer applies. Msg is MsgNone, Peer is the node itself, and
// Result carries the TimerKind, as in a Timer event.
func IgnoredTimer(node NodeID, t Timer) Event {
	return Event{Kind: EvIgnored, Node: node, Peer: node, Txn: t.Txn, Result: Result(t.Kind)}
}
