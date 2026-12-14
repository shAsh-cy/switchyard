// Package psp implements the payer PSP actor: client idempotency keys with
// request fingerprints, Pay submission, the client deadline, and Status
// polling (docs/PROTOCOL.md §6).
//
// The PSP persists one record per idempotency key before it sends Pay. It
// re-sends Pay with backoff until any StatusReply acknowledges it, then polls
// Status with backoff until it holds a terminal status. The switch also
// notifies it of a terminal status without being asked (ADR 0016), which
// usually ends the polling early. It only ever reports a terminal status
// copied from a StatusReply.
//
// # Persisted encodings
//
// All integers are little-endian.
//
// Idempotency record (key SpaceIdem, ID = IdemKey), 64 bytes:
//
//	offset 0   uint8   record version, 1
//	offset 1   uint8   state (core.PSPState)
//	offset 2   6 bytes zero
//	offset 8   uint64  request fingerprint
//	offset 16  uint64  allocated TxnID
//	offset 24  int64   amount in paise
//	offset 32  uint64  payer account
//	offset 40  uint64  payee account
//	offset 48  uint64  tenant
//	offset 56  uint64  MsgID of the client's original ClientPay
//
// # Retention
//
// With a retention window (core.Config.Retention), the PSP deletes a
// terminal record once no message about it has arrived for the window
// (docs/adr/0021). The idempotency key is then forgotten: a ClientPay with
// it starts a new payment, so the window is also the shortest time for
// which a key is honoured.
package psp

import (
	"encoding/binary"
	"errors"
	"fmt"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/mutation"
	"github.com/shAsh-cy/switchyard/internal/core/ordered"
)

// ErrNoTxnID reports that the IDSource returned transaction 0, which is not
// a valid transaction ID. Nothing is persisted; the request may be retried.
var ErrNoTxnID = errors.New("psp: the ID source returned transaction 0")

// RecordSize is the size of an encoded idempotency record.
const RecordSize = 64

const recordVersion = 1

// request is the PSP's state for one idempotency key.
type request struct {
	fp       core.Fingerprint
	txn      core.TxnID
	amount   core.Paise
	payer    core.AccountID
	payee    core.AccountID
	tenant   core.TenantID
	clientID core.MsgID
	key      core.IdemKey
	state    core.PSPState
	// acked records that the switch answered Pay. Not persisted: after a
	// restart the PSP re-sends Pay, which the switch answers idempotently.
	acked bool
	// attempt and retryPending drive the single retry or poll timer
	// (ADR 0012). Not persisted.
	attempt      uint32
	retryPending bool
}

// PSP is the PSP actor. It implements core.Actor and core.PSPView.
type PSP struct {
	env     core.Env
	byKey   map[core.IdemKey]*request
	byTxn   map[core.TxnID]*request
	backoff core.Backoff
	ret     core.Retention[core.IdemKey]
	// Scratch values reused by every step so that the hot path does not
	// allocate.
	batch  core.Batch
	buf    []byte
	out    core.Message
	ev     core.Event
	pruned []core.IdemKey
}

// New constructs a PSP for env. Call Recover before use.
func New(env core.Env) (*PSP, error) {
	return &PSP{
		env:     env,
		byKey:   make(map[core.IdemKey]*request),
		byTxn:   make(map[core.TxnID]*request),
		backoff: core.Backoff{Base: env.Config.PollBase, Cap: env.Config.PollCap},
		buf:     make([]byte, 0, RecordSize),
	}, nil
}

// Factory adapts New to core.Factory.
func Factory(env core.Env) (core.Actor, error) { return New(env) }

// Recover implements core.Actor. For every non-terminal record it re-sends
// Pay and arms the retry timer, plus the client deadline for a record that
// has not reported PENDING yet.
func (p *PSP) Recover() error {
	p.byKey = make(map[core.IdemKey]*request)
	p.byTxn = make(map[core.TxnID]*request)
	p.ret = core.NewRetention[core.IdemKey](p.env.Config.Retention, p.env.Mut)
	if err := p.env.Store.Load(p.restore); err != nil {
		return fmt.Errorf("psp: recover: %w", err)
	}
	for _, k := range ordered.Keys(p.byKey) {
		r := p.byKey[k]
		if r.state.Terminal() {
			p.ret.Settle(k, p.env.Clock)
			continue
		}
		p.sendPay(r)
		p.armRetry(r)
		if r.state == core.PSPSubmitted {
			p.armDeadline(r)
		}
	}
	return nil
}

func (p *PSP) restore(k core.Key, v []byte) error {
	if k.Space != core.SpaceIdem {
		return fmt.Errorf("psp: unexpected key space %d: %w", k.Space, core.ErrCorrupt)
	}
	r, err := decodeRecord(v)
	if err != nil {
		return fmt.Errorf("psp: record %d: %w", k.ID, err)
	}
	r.key = core.IdemKey(k.ID)
	p.byKey[r.key] = r
	p.byTxn[r.txn] = r
	return nil
}

// Handle implements core.Actor.
func (p *PSP) Handle(m *core.Message) error {
	if p.env.Auth.Verify(m) != nil {
		p.ignore(m)
		return nil
	}
	switch m.Kind {
	case core.MsgClientPay:
		if m.From == core.NodeClient {
			return p.clientPay(m)
		}
	case core.MsgClientStatus:
		if m.From == core.NodeClient {
			p.clientStatus(m)
			return nil
		}
	case core.MsgStatusReply:
		if m.From == core.NodeSwitch {
			return p.statusReply(m)
		}
	case core.MsgNone, core.MsgClientReply, core.MsgPay, core.MsgStatus,
		core.MsgDebitReserve, core.MsgReserveReply, core.MsgDebitCommit, core.MsgCommitReply,
		core.MsgDebitVoid, core.MsgVoidReply, core.MsgCredit, core.MsgCreditReply,
		core.MsgCreditCancel, core.MsgCancelReply, core.MsgOpenAccount, core.MsgOpenReply:
	}
	p.ignore(m)
	return nil
}

// Fire implements core.Actor.
func (p *PSP) Fire(t core.Timer) error {
	if t.Kind == core.TimerPrune {
		return p.prune()
	}
	r := p.byTxn[t.Txn]
	if r == nil {
		return nil
	}
	switch t.Kind {
	case core.TimerStatusPoll:
		p.poll(r)
	case core.TimerClientDeadline:
		if r.state == core.PSPSubmitted {
			return p.move(r, core.PSPPending)
		}
		p.ev = core.IgnoredTimer(p.env.Node, t)
		p.env.Observer.Observe(&p.ev)
	case core.TimerNone, core.TimerRetry, core.TimerReserveDeadline, core.TimerCreditDeadline, core.TimerPrune:
	}
	return nil
}

// Requests implements core.PSPView.
func (p *PSP) Requests(visit func(core.IdemKey, core.Fingerprint, core.TxnID, core.PSPState)) {
	for _, k := range ordered.Keys(p.byKey) {
		r := p.byKey[k]
		visit(k, r.fp, r.txn, r.state)
	}
}

// clientPay handles a ClientPay. Mutation M07 skips the fingerprint
// comparison here.
func (p *PSP) clientPay(m *core.Message) error {
	p.ret.Touch(m.Key, p.env.Clock)
	r := p.byKey[m.Key]
	if r == nil {
		return p.submit(m)
	}
	if !p.env.Mut.Has(mutation.M07) {
		if r.fp != m.Fingerprint {
			p.replyClient(m.ID, m.Key, m.Fingerprint, 0, core.StatusRejected, core.ReasonIdemMismatch)
			return nil
		}
	}
	p.replyClient(m.ID, m.Key, r.fp, r.txn, status(r.state), core.ReasonNone)
	return nil
}

// submit allocates a transaction for a new key, persists the record, and
// only then sends Pay.
func (p *PSP) submit(m *core.Message) error {
	id := p.env.IDs.NextTxn()
	if id == 0 {
		// Transaction 0 means "none" everywhere, so nothing is persisted
		// and the request fails; the client retries it.
		return fmt.Errorf("psp: key %d: %w", m.Key, ErrNoTxnID)
	}
	r := &request{
		key: m.Key, fp: m.Fingerprint, txn: id,
		amount: m.Amount, payer: m.Payer, payee: m.Payee, tenant: m.Tenant, clientID: m.ID,
	}
	if err := p.move(r, core.PSPSubmitted); err != nil {
		return err
	}
	p.byKey[r.key] = r
	p.byTxn[r.txn] = r
	p.sendPay(r)
	p.armDeadline(r)
	p.armRetry(r)
	return nil
}

// statusReply handles the switch's answer to Pay or Status, and its
// unsolicited terminal notification (ADR 0016). Terminal statuses are
// copied, never inferred. A terminal status is a stable fact (I5), so it is
// accepted whether or not the PSP asked for it; a notification that is not
// terminal is ignored.
func (p *PSP) statusReply(m *core.Message) error {
	r := p.byTxn[m.Txn]
	if r != nil {
		p.ret.Touch(r.key, p.env.Clock)
	}
	if r == nil || r.state.Terminal() || !answers(m) {
		p.ignore(m)
		return nil
	}
	switch m.Status {
	case core.StatusPending:
		if !r.acked {
			r.acked = true
			r.attempt = 0
		}
		return nil
	case core.StatusUnknown:
		r.acked = false
		p.sendPay(r)
		return nil
	case core.StatusCompleted:
		return p.move(r, core.PSPCompleted)
	case core.StatusFailed:
		return p.move(r, core.PSPFailed)
	case core.StatusReversed:
		return p.move(r, core.PSPReversed)
	case core.StatusRejected:
	}
	p.ignore(m)
	return nil
}

// answers reports whether m is a StatusReply the PSP acts on: the answer to
// its Pay or Status, or a terminal notification from the switch.
func answers(m *core.Message) bool {
	switch m.ID {
	case core.MsgIDFor(m.Txn, core.StepPay), core.MsgIDFor(m.Txn, core.StepStatus):
		return true
	case core.MsgIDFor(m.Txn, core.StepNotify):
		return m.Status.Terminal()
	}
	return false
}

// clientStatus answers a ClientStatus with the current status of the key,
// UNKNOWN if the key was never used.
func (p *PSP) clientStatus(m *core.Message) {
	p.ret.Touch(m.Key, p.env.Clock)
	r := p.byKey[m.Key]
	if r == nil {
		p.replyClient(m.ID, m.Key, m.Fingerprint, 0, core.StatusUnknown, core.ReasonNone)
		return
	}
	p.replyClient(m.ID, m.Key, r.fp, r.txn, status(r.state), core.ReasonNone)
}

// move commits r's new state, then observes the transition. Reaching
// PSP_PENDING or a terminal state reports to the client.
func (p *PSP) move(r *request, next core.PSPState) error {
	from := r.state
	p.batch.Reset()
	p.buf = appendRecord(p.buf[:0], r, next)
	p.batch.Put(core.Key{Space: core.SpaceIdem, ID: uint64(r.key)}, p.buf)
	p.ev = core.Event{Kind: core.EvTransition, Node: p.env.Node, Txn: r.txn, StateFrom: from.Code(), StateTo: next.Code()}
	p.batch.Emit(&p.ev)
	if err := p.env.Store.Update(&p.batch); err != nil {
		return fmt.Errorf("psp: txn %d to %s: %w", r.txn, next, err)
	}
	r.state = next
	if next.Terminal() {
		p.ret.Settle(r.key, p.env.Clock)
	}
	if next != core.PSPSubmitted {
		p.replyClient(r.clientID, r.key, r.fp, r.txn, status(next), core.ReasonNone)
	}
	return nil
}

// prune deletes every terminal record whose retention window has passed,
// in one commit, and then prunes the store.
func (p *PSP) prune() error {
	var err error
	p.pruned, err = p.ret.Sweep(&p.env, &p.batch, p.pruned, p.stagePrune, p.forget)
	if err != nil {
		return fmt.Errorf("psp: prune: %w", err)
	}
	return nil
}

func (p *PSP) stagePrune(k core.IdemKey, b *core.Batch) {
	r := p.byKey[k]
	b.Delete(core.Key{Space: core.SpaceIdem, ID: uint64(k)})
	p.ev = core.Event{Kind: core.EvPrune, Node: p.env.Node, Txn: r.txn, StateTo: r.state.Code()}
	b.Emit(&p.ev)
}

func (p *PSP) forget(k core.IdemKey) {
	delete(p.byTxn, p.byKey[k].txn)
	delete(p.byKey, k)
}

// poll handles the retry or poll timer: Pay until acknowledged, then Status.
func (p *PSP) poll(r *request) {
	r.retryPending = false
	if r.state.Terminal() {
		return
	}
	if r.acked {
		p.send(r, core.MsgStatus, core.StepStatus)
	} else {
		p.sendPay(r)
	}
	r.attempt++
	p.armRetry(r)
}

func (p *PSP) armRetry(r *request) {
	if r.retryPending {
		return
	}
	r.retryPending = true
	p.env.Clock.Arm(p.backoff.Delay(r.attempt, p.env.Rand), core.Timer{Txn: r.txn, Kind: core.TimerStatusPoll})
}

func (p *PSP) armDeadline(r *request) {
	p.env.Clock.Arm(p.env.Config.ClientDeadline, core.Timer{Txn: r.txn, Kind: core.TimerClientDeadline})
}

func (p *PSP) sendPay(r *request) { p.send(r, core.MsgPay, core.StepPay) }

// send sends Pay or Status for r. Pay carries the payment details and, for
// correlation only, the client's key and fingerprint.
func (p *PSP) send(r *request, kind core.MsgKind, step core.Step) {
	p.out = core.Message{
		ID: core.MsgIDFor(r.txn, step), Txn: r.txn, Kind: kind, From: p.env.Node, To: core.NodeSwitch,
	}
	if kind == core.MsgPay {
		p.out.Amount, p.out.Payer, p.out.Payee, p.out.Tenant = r.amount, r.payer, r.payee, r.tenant
		p.out.Key, p.out.Fingerprint = r.key, r.fp
	}
	p.env.Auth.Seal(&p.out)
	p.env.Net.Send(&p.out)
}

func (p *PSP) replyClient(id core.MsgID, key core.IdemKey, fp core.Fingerprint, txn core.TxnID,
	st core.PaymentStatus, why core.Reason) {
	p.out = core.Message{
		ID: id, Txn: txn, Kind: core.MsgClientReply, From: p.env.Node, To: core.NodeClient,
		Key: key, Fingerprint: fp, Status: st, Reason: why,
	}
	p.env.Auth.Seal(&p.out)
	p.env.Net.Send(&p.out)
}

func (p *PSP) ignore(m *core.Message) {
	p.ev = core.Event{
		Kind:   core.EvIgnored,
		Node:   p.env.Node,
		Peer:   m.From,
		Txn:    m.Txn,
		MsgID:  m.ID,
		Msg:    m.Kind,
		Result: m.Result,
	}
	p.env.Observer.Observe(&p.ev)
}

// status maps a PSP state to the status reported to the client.
func status(s core.PSPState) core.PaymentStatus {
	switch s {
	case core.PSPCompleted:
		return core.StatusCompleted
	case core.PSPFailed:
		return core.StatusFailed
	case core.PSPReversed:
		return core.StatusReversed
	case core.PSPSubmitted, core.PSPPending:
		return core.StatusPending
	case core.PSPNone:
	}
	return core.StatusUnknown
}

func appendRecord(dst []byte, r *request, st core.PSPState) []byte {
	dst = append(dst, recordVersion, byte(st), 0, 0, 0, 0, 0, 0)
	dst = binary.LittleEndian.AppendUint64(dst, uint64(r.fp))
	dst = binary.LittleEndian.AppendUint64(dst, uint64(r.txn))
	dst = binary.LittleEndian.AppendUint64(dst, uint64(r.amount))
	dst = binary.LittleEndian.AppendUint64(dst, uint64(r.payer))
	dst = binary.LittleEndian.AppendUint64(dst, uint64(r.payee))
	dst = binary.LittleEndian.AppendUint64(dst, uint64(r.tenant))
	return binary.LittleEndian.AppendUint64(dst, uint64(r.clientID))
}

func decodeRecord(v []byte) (*request, error) {
	const padStart, padEnd = 2, 8
	if len(v) != RecordSize || v[0] != recordVersion {
		return nil, core.ErrCorrupt
	}
	for _, c := range v[padStart:padEnd] {
		if c != 0 {
			return nil, core.ErrCorrupt
		}
	}
	le := binary.LittleEndian
	return &request{
		state:    core.PSPState(v[1]),
		fp:       core.Fingerprint(le.Uint64(v[8:])),
		txn:      core.TxnID(le.Uint64(v[16:])),
		amount:   core.Paise(le.Uint64(v[24:])),
		payer:    core.AccountID(le.Uint64(v[32:])),
		payee:    core.AccountID(le.Uint64(v[40:])),
		tenant:   core.TenantID(le.Uint64(v[48:])),
		clientID: core.MsgID(le.Uint64(v[56:])),
	}, nil
}
