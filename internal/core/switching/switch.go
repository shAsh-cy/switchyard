// Package switching implements the switch actor: the payment state machine
// with a transactional outbox, fencing, deadlines, and retries
// (docs/PROTOCOL.md §4). The package is not named "switch" because that is a
// Go keyword.
//
// Every transition writes the new state and the request it makes outstanding
// (the outbox entry) in one Storage.Update, and only then sends. A retry
// timer re-sends the outstanding request with exponential backoff and full
// jitter; at most one retry timer is pending per transaction (ADR 0012).
//
// # Persisted encodings
//
// All integers are little-endian.
//
// Transaction record (key SpaceTxn, ID = TxnID), 40 bytes:
//
//	offset 0   uint8   record version, 1
//	offset 1   uint8   state (core.SwitchState)
//	offset 2   6 bytes zero
//	offset 8   int64   amount in paise
//	offset 16  uint64  payer account
//	offset 24  uint64  payee account
//	offset 32  uint64  tenant
//
// Outbox entry (key SpaceOutbox, ID = TxnID): the core.EncodedSize encoding
// (core.Message.AppendBinary) of the outstanding request with a zero tag. It
// is sealed when sent. Terminal transactions have no outbox entry.
//
// # Retention
//
// With a retention window (core.Config.Retention), the switch deletes the
// record of a terminal transaction once no message about it has arrived for
// the window (docs/adr/0023).
package switching

import (
	"encoding/binary"
	"fmt"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/mutation"
	"github.com/shAsh-cy/switchyard/internal/core/ordered"
)

// TxnRecordSize is the size of an encoded transaction record.
const TxnRecordSize = 40

const txnRecordVersion = 1

// txn is the switch's state for one payment.
type txn struct {
	// req is the outstanding request, from the outbox. Kind is MsgNone when
	// nothing is outstanding.
	req    core.Message
	amount core.Paise
	payer  core.AccountID
	payee  core.AccountID
	tenant core.TenantID
	state  core.SwitchState
	// attempt counts re-sends of req, for the backoff. Not persisted.
	attempt uint32
	// retryPending is set while a retry timer is armed (ADR 0012). Not
	// persisted.
	retryPending bool
}

// Switch is the switch actor. It implements core.Actor and core.SwitchView.
type Switch struct {
	env     core.Env
	txns    map[core.TxnID]*txn
	backoff core.Backoff
	ret     core.Retention[core.TxnID]
	// slab holds the records of txns.
	slab core.Slab[txn]
	// Scratch values reused by every step so that the hot path does not
	// allocate.
	batch  core.Batch
	buf    []byte
	out    core.Message
	ev     core.Event
	next   txn
	pruned []core.TxnID
}

// New constructs a switch for env. Call Recover before use.
func New(env core.Env) (*Switch, error) {
	return &Switch{
		env:     env,
		txns:    make(map[core.TxnID]*txn),
		backoff: core.Backoff{Base: env.Config.RetryBase, Cap: env.Config.RetryCap},
		buf:     make([]byte, 0, core.EncodedSize),
	}, nil
}

// Factory adapts New to core.Factory.
func Factory(env core.Env) (core.Actor, error) { return New(env) }

// Recover implements core.Actor. It rebuilds every transaction from storage,
// re-sends every outbox entry, and re-arms one retry timer per non-terminal
// transaction plus the deadline of its state, for the full duration.
func (s *Switch) Recover() error {
	s.txns = make(map[core.TxnID]*txn)
	s.ret = core.NewRetention[core.TxnID](s.env.Config.Retention, s.env.Mut)
	if err := s.env.Store.Load(s.restore); err != nil {
		return fmt.Errorf("switch: recover: %w", err)
	}
	s.ret.Reserve(len(s.txns))
	for _, id := range ordered.Keys(s.txns) {
		t := s.txns[id]
		if t.state.Terminal() {
			s.ret.Settle(id, s.env.Clock)
			continue
		}
		s.send(&t.req)
		if !s.env.Mut.Has(mutation.M10) {
			s.rearm(id, t)
		}
	}
	return nil
}

// rearm arms the retry timer and the state's deadline after a restart.
// Mutation M10 skips the call in Recover.
func (s *Switch) rearm(id core.TxnID, t *txn) {
	s.armRetry(id, t)
	s.armDeadline(id, t.state)
}

func (s *Switch) restore(k core.Key, v []byte) error {
	switch k.Space {
	case core.SpaceTxn:
		t := s.slab.New()
		if err := decodeTxn(v, t); err != nil {
			return fmt.Errorf("txn %d: %w", k.ID, err)
		}
		s.txns[core.TxnID(k.ID)] = t
		return nil
	case core.SpaceOutbox:
		t := s.txns[core.TxnID(k.ID)]
		if t == nil {
			return fmt.Errorf("outbox %d without a transaction: %w", k.ID, core.ErrCorrupt)
		}
		if err := core.DecodeMessage(v, &t.req); err != nil {
			return fmt.Errorf("outbox %d: %w", k.ID, err)
		}
		return nil
	case core.SpaceMeta, core.SpaceAccount, core.SpaceInbox, core.SpaceIdem:
	}
	return fmt.Errorf("unexpected key space %d: %w", k.Space, core.ErrCorrupt)
}

// Handle implements core.Actor.
func (s *Switch) Handle(m *core.Message) error {
	if s.env.Auth.Verify(m) != nil {
		s.ignore(m)
		return nil
	}
	s.ret.Touch(m.Txn, s.env.Clock)
	switch m.Kind {
	case core.MsgPay:
		if m.From == core.NodePSP {
			return s.pay(m)
		}
	case core.MsgStatus:
		if m.From == core.NodePSP {
			s.replyStatus(m)
			return nil
		}
	case core.MsgReserveReply, core.MsgCreditReply, core.MsgCommitReply, core.MsgVoidReply, core.MsgCancelReply:
		return s.result(m)
	case core.MsgNone, core.MsgClientPay, core.MsgClientStatus, core.MsgClientReply, core.MsgStatusReply,
		core.MsgDebitReserve, core.MsgDebitCommit, core.MsgDebitVoid, core.MsgCredit, core.MsgCreditCancel,
		core.MsgOpenAccount, core.MsgOpenReply:
	}
	s.ignore(m)
	return nil
}

// Fire implements core.Actor.
// A deadline that no longer applies is ignored with an Ignored event.
func (s *Switch) Fire(tm core.Timer) error {
	if tm.Kind == core.TimerPrune {
		return s.prune()
	}
	t := s.txns[tm.Txn]
	if t != nil && tm.Kind == core.TimerRetry {
		s.retry(tm.Txn, t)
		return nil
	}
	if t != nil {
		if next, ok := onDeadline(t.state, tm.Kind); ok {
			return s.move(tm.Txn, t, next)
		}
	}
	if tm.Kind != core.TimerRetry {
		s.ev = core.IgnoredTimer(s.env.Node, tm)
		s.env.Observer.Observe(&s.ev)
	}
	return nil
}

// Txns implements core.SwitchView.
func (s *Switch) Txns(visit func(core.TxnID, core.SwitchState)) {
	for _, id := range ordered.Keys(s.txns) {
		visit(id, s.txns[id].state)
	}
}

// pay handles a Pay. A known transaction gets its current status; a new one
// is validated and either started or failed without contacting any bank.
func (s *Switch) pay(m *core.Message) error {
	if s.txns[m.Txn] != nil {
		s.replyStatus(m)
		return nil
	}
	t := s.slab.New()
	*t = txn{amount: m.Amount, payer: m.Payer, payee: m.Payee, tenant: m.Tenant}
	next := core.SwitchFailed
	if s.valid(m) {
		next = core.SwitchInitiated
	}
	if err := s.move(m.Txn, t, next); err != nil {
		s.slab.Free(t)
		return err
	}
	s.txns[m.Txn] = t
	s.replyStatus(m)
	return nil
}

func (s *Switch) valid(m *core.Message) bool {
	return m.Amount >= 1 && m.Amount <= core.MaxPaymentAmount &&
		s.bankExists(m.Payer.Bank()) && s.bankExists(m.Payee.Bank())
}

// bankExists reports whether b is in [FirstBank, BankNode(Banks-1)].
func (s *Switch) bankExists(b core.NodeID) bool {
	return b >= core.FirstBank && int(b-core.FirstBank) < s.env.Banks
}

// result handles a bank reply after fencing it. Mutation M04 accepts a late
// RESERVED in REVERSAL_PENDING here, between fencing and onResult, and
// mutation M11 records a reversal as FAILED.
func (s *Switch) result(m *core.Message) error {
	t := s.txns[m.Txn]
	if t == nil || fenced(t, m) {
		s.ignore(m)
		return nil
	}
	if s.env.Mut.Has(mutation.M04) {
		// A late RESERVED means the debit went through after all, so the
		// payment can resume instead of being reversed.
		if t.state == core.SwitchReversalPending && m.Kind == core.MsgReserveReply && m.Result == core.ResultReserved {
			return s.move(m.Txn, t, core.SwitchDebitReserved)
		}
	}
	next, ok := onResult(t.state, m)
	if !ok {
		s.ignore(m)
		return nil
	}
	if s.env.Mut.Has(mutation.M11) {
		// A reversed payment moved no money in the end, so report it as
		// failed.
		if next == core.SwitchReversed {
			next = core.SwitchFailed
		}
	}
	return s.move(m.Txn, t, next)
}

// move commits t's transition to next together with the request next keeps
// outstanding, then observes, sends, and arms timers. t is changed only
// after the commit succeeds.
func (s *Switch) move(id core.TxnID, t *txn, next core.SwitchState) error {
	s.next = *t
	s.next.state = next
	s.next.req = request(id, t, next)
	s.ev = core.Event{Kind: core.EvTransition, Node: s.env.Node, Txn: id, StateFrom: t.state.Code(), StateTo: next.Code()}
	if err := s.settle(id, t.state); err != nil {
		return fmt.Errorf("switch: txn %d to %s: %w", id, next, err)
	}
	*t = s.next
	t.attempt = 0
	if next.Terminal() {
		s.ret.Settle(id, s.env.Clock)
		return nil
	}
	s.send(&t.req)
	s.armDeadline(id, next)
	if !t.retryPending {
		s.armRetry(id, t)
	}
	return nil
}

// settle commits s.next and then, if its outcome has just been decided,
// notifies the PSP. The notification is sent only after the commit, so the
// PSP never learns an outcome that a crash could still undo. Mutation M16
// notifies first.
func (s *Switch) settle(id core.TxnID, from core.SwitchState) error {
	if s.env.Mut.Has(mutation.M16) {
		// The outcome is decided, so tell the PSP while the commit is
		// written.
		s.notify(id, from, s.next.state)
		return s.commit(id, from, &s.next)
	}
	if err := s.commit(id, from, &s.next); err != nil {
		return err
	}
	s.notify(id, from, s.next.state)
	return nil
}

// status is the status the switch reports for state st (core.SwitchState.
// Status). Mutation M19 reports COMPLETED from CREDIT_UNCERTAIN, where the
// credit may still be cancelled.
func (s *Switch) status(st core.SwitchState) core.PaymentStatus {
	if s.env.Mut.Has(mutation.M19) {
		// The credit was sent, so it has most likely been applied.
		if st == core.SwitchCreditUncertain {
			return core.StatusCompleted
		}
		return st.Status()
	}
	return st.Status()
}

// notify sends the PSP an unsolicited StatusReply when the reported status
// becomes terminal on the move from one state to the next: at CREDIT_POSTED
// for a completed payment, at the terminal state otherwise (ADR 0016,
// ADR 0024). It is a hint: it has no outbox entry, is never re-sent, and
// is not recovered. The PSP's Status polling remains the mechanism that
// guarantees it learns the outcome. A Pay that fails at once (from no
// state) is not notified: the reply to the Pay carries the status.
func (s *Switch) notify(id core.TxnID, from, to core.SwitchState) {
	st := s.status(to)
	if !st.Terminal() || s.status(from).Terminal() || from == core.SwitchNone {
		return
	}
	s.out = core.Message{
		ID: core.MsgIDFor(id, core.StepNotify), Txn: id, Kind: core.MsgStatusReply,
		From: s.env.Node, To: core.NodePSP, Status: st,
	}
	s.env.Auth.Seal(&s.out)
	s.env.Net.Send(&s.out)
}

// commit writes the transaction record, its outbox entry, and the staged
// transition event s.ev in one Update. A move into a terminal state deletes
// the outbox entry, which only a transaction recorded before (from a
// state other than none) has. Mutation M02 splits this into two commits.
func (s *Switch) commit(id core.TxnID, from core.SwitchState, t *txn) error {
	s.batch.Reset()
	s.batch.Emit(&s.ev)
	s.buf = appendTxn(s.buf[:0], t)
	s.batch.Put(core.Key{Space: core.SpaceTxn, ID: uint64(id)}, s.buf)
	if s.env.Mut.Has(mutation.M02) {
		// Commit the state first; the outbox entry follows in its own batch.
		if err := s.env.Store.Update(&s.batch); err != nil {
			return err
		}
		s.batch.Reset()
	}
	outbox := core.Key{Space: core.SpaceOutbox, ID: uint64(id)}
	switch {
	case !t.state.Terminal():
		s.buf = t.req.AppendBinary(s.buf[:0])
		s.batch.Put(outbox, s.buf)
	case from != core.SwitchNone:
		s.batch.Delete(outbox)
	}
	if s.batch.Len() == 0 {
		return nil
	}
	return s.env.Store.Update(&s.batch)
}

// prune deletes the record of every terminal transaction whose retention
// window has passed, in one commit, and then prunes the store. A terminal
// transaction has no outbox entry.
func (s *Switch) prune() error {
	var err error
	s.pruned, err = s.ret.Sweep(&s.env, &s.batch, s.pruned, s.stagePrune, s.forget)
	if err != nil {
		return fmt.Errorf("switch: prune: %w", err)
	}
	return nil
}

func (s *Switch) stagePrune(id core.TxnID, b *core.Batch) {
	b.Delete(core.Key{Space: core.SpaceTxn, ID: uint64(id)})
	s.ev = core.Event{Kind: core.EvPrune, Node: s.env.Node, Txn: id, StateTo: s.txns[id].state.Code()}
	b.Emit(&s.ev)
}

func (s *Switch) forget(id core.TxnID) {
	s.slab.Free(s.txns[id])
	delete(s.txns, id)
}

// retry handles the retry timer: it re-sends the outstanding request and
// re-arms. Mutation M08 gives the re-sent request a fresh msg_id here.
func (s *Switch) retry(id core.TxnID, t *txn) {
	t.retryPending = false
	if t.state.Terminal() || t.req.Kind == core.MsgNone {
		return
	}
	if s.env.Mut.Has(mutation.M08) {
		// Each attempt is a new request, so it gets a new msg_id.
		t.req.ID = core.MsgID(s.env.Rand.Uint64())
	}
	s.send(&t.req)
	t.attempt++
	s.armRetry(id, t)
}

func (s *Switch) armRetry(id core.TxnID, t *txn) {
	t.retryPending = true
	s.env.Clock.Arm(s.backoff.Delay(t.attempt, s.env.Rand), core.Timer{Txn: id, Kind: core.TimerRetry})
}

func (s *Switch) armDeadline(id core.TxnID, st core.SwitchState) {
	if kind, d := deadline(st, &s.env.Config); kind != core.TimerNone {
		s.env.Clock.Arm(d, core.Timer{Txn: id, Kind: kind})
	}
}

// send seals and sends a copy of req. A missing outbox entry (MsgNone) sends
// nothing.
func (s *Switch) send(req *core.Message) {
	if req.Kind == core.MsgNone {
		return
	}
	s.out = *req
	s.env.Auth.Seal(&s.out)
	s.env.Net.Send(&s.out)
}

// replyStatus answers a Pay or Status with the current status, UNKNOWN for a
// transaction never seen.
func (s *Switch) replyStatus(m *core.Message) {
	status := core.StatusUnknown
	if t := s.txns[m.Txn]; t != nil {
		status = s.status(t.state)
	}
	s.out = core.Message{ID: m.ID, Txn: m.Txn, Kind: core.MsgStatusReply, From: s.env.Node, To: m.From, Status: status}
	s.env.Auth.Seal(&s.out)
	s.env.Net.Send(&s.out)
}

func (s *Switch) ignore(m *core.Message) {
	s.ev = core.IgnoredMessage(s.env.Node, m)
	s.env.Observer.Observe(&s.ev)
}

func appendTxn(dst []byte, t *txn) []byte {
	dst = append(dst, txnRecordVersion, byte(t.state), 0, 0, 0, 0, 0, 0)
	dst = binary.LittleEndian.AppendUint64(dst, uint64(t.amount))
	dst = binary.LittleEndian.AppendUint64(dst, uint64(t.payer))
	dst = binary.LittleEndian.AppendUint64(dst, uint64(t.payee))
	return binary.LittleEndian.AppendUint64(dst, uint64(t.tenant))
}

// decodeTxn decodes a transaction record into t, which must be zero.
func decodeTxn(v []byte, t *txn) error {
	const padStart, padEnd = 2, 8
	if len(v) != TxnRecordSize || v[0] != txnRecordVersion {
		return core.ErrCorrupt
	}
	for _, c := range v[padStart:padEnd] {
		if c != 0 {
			return core.ErrCorrupt
		}
	}
	le := binary.LittleEndian
	t.state = core.SwitchState(v[1])
	t.amount = core.Paise(le.Uint64(v[8:]))
	t.payer = core.AccountID(le.Uint64(v[16:]))
	t.payee = core.AccountID(le.Uint64(v[24:]))
	t.tenant = core.TenantID(le.Uint64(v[32:]))
	return nil
}
