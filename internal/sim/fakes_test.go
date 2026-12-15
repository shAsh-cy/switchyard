package sim

import (
	"crypto/sha256"
	"encoding/binary"
	"hash"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// The fake actors below implement a much simplified payment flow so that the
// simulator can be tested before the real actors exist:
//
//	client --ClientPay--> psp --Pay--> switch --DebitReserve--> payer bank
//
// The PSP persists each idempotency key, answers duplicates and rejects key
// reuse, and polls the switch with Pay until it learns a terminal status.
// The switch completes a payment when the payer bank replies. Every step
// commits to storage before it sends, as the real actors must.

const fakePollEvery = 100 * core.Millisecond

type fakeBase struct {
	env   core.Env
	batch core.Batch
	out   core.Message
	ev    core.Event
	buf   [32]byte
}

func (f *fakeBase) send(m *core.Message) {
	m.From = f.env.Node
	f.env.Net.Send(m)
}

func (f *fakeBase) transition(txn core.TxnID, from, to core.StateCode) {
	f.ev = core.Event{Kind: core.EvTransition, Node: f.env.Node, Txn: txn, StateFrom: from, StateTo: to}
	f.env.Observer.Observe(&f.ev)
}

func (f *fakeBase) put(space core.Space, id uint64, vals ...uint64) error {
	f.batch.Reset()
	b := f.buf[:0]
	for _, v := range vals {
		b = binary.LittleEndian.AppendUint64(b, v)
	}
	f.batch.Put(core.Key{Space: space, ID: id}, b)
	return f.env.Store.Update(&f.batch)
}

// fakePSP --------------------------------------------------------------------

type pspRec struct {
	fp    core.Fingerprint
	txn   core.TxnID
	state core.PSPState
	pay   core.Message
}

type fakePSP struct {
	fakeBase
	keys map[core.IdemKey]*pspRec
	txns map[core.TxnID]*pspRec
}

func newFakePSP(env core.Env) (core.Actor, error) {
	return &fakePSP{fakeBase: fakeBase{env: env}, keys: map[core.IdemKey]*pspRec{}, txns: map[core.TxnID]*pspRec{}}, nil
}

func (p *fakePSP) Recover() error {
	return p.env.Store.Load(func(k core.Key, v []byte) error {
		le := binary.LittleEndian
		r := &pspRec{fp: core.Fingerprint(le.Uint64(v)), txn: core.TxnID(le.Uint64(v[8:])), state: core.PSPState(le.Uint64(v[16:]))}
		r.pay = core.Message{
			Kind: core.MsgPay, To: core.NodeSwitch, ID: core.MsgIDFor(r.txn, core.StepPay), Txn: r.txn,
			Amount: core.Paise(le.Uint64(v[24:])), Payer: core.AccountID(le.Uint64(v[32:])),
		}
		p.keys[core.IdemKey(k.ID)] = r
		p.txns[r.txn] = r
		if !r.state.Terminal() {
			p.env.Clock.Arm(fakePollEvery, core.Timer{Txn: r.txn, Kind: core.TimerStatusPoll})
		}
		return nil
	})
}

func (p *fakePSP) save(key core.IdemKey, r *pspRec) error {
	return p.put(core.SpaceIdem, uint64(key), uint64(r.fp), uint64(r.txn), uint64(r.state),
		uint64(r.pay.Amount), uint64(r.pay.Payer))
}

func (p *fakePSP) reply(m *core.Message, txn core.TxnID, st core.PaymentStatus) {
	p.out = core.Message{Kind: core.MsgClientReply, To: core.NodeClient, ID: m.ID, Key: m.Key,
		Fingerprint: m.Fingerprint, Txn: txn, Status: st}
	p.send(&p.out)
}

func (p *fakePSP) Handle(m *core.Message) error {
	if m.Kind == core.MsgClientPay {
		return p.clientPay(m)
	}
	if m.Kind == core.MsgStatusReply {
		return p.statusReply(m)
	}
	return nil
}

func (p *fakePSP) clientPay(m *core.Message) error {
	if r, ok := p.keys[m.Key]; ok {
		if r.fp != m.Fingerprint {
			p.reply(m, 0, core.StatusRejected)
			return nil
		}
		p.reply(m, r.txn, core.StatusPending)
		return nil
	}
	txn := p.env.IDs.NextTxn()
	r := &pspRec{fp: m.Fingerprint, txn: txn, state: core.PSPSubmitted}
	r.pay = core.Message{Kind: core.MsgPay, To: core.NodeSwitch, ID: core.MsgIDFor(txn, core.StepPay),
		Txn: txn, Amount: m.Amount, Payer: m.Payer, Payee: m.Payee}
	if err := p.save(m.Key, r); err != nil {
		return err
	}
	p.keys[m.Key] = r
	p.txns[txn] = r
	p.transition(txn, 0, core.PSPSubmitted.Code())
	p.out = r.pay
	p.send(&p.out)
	p.reply(m, txn, core.StatusPending)
	p.env.Clock.Arm(fakePollEvery, core.Timer{Txn: txn, Kind: core.TimerStatusPoll})
	return nil
}

func (p *fakePSP) statusReply(m *core.Message) error {
	r, ok := p.txns[m.Txn]
	if !ok || r.state.Terminal() || m.Status != core.StatusCompleted {
		return nil
	}
	for k, kr := range p.keys {
		if kr == r {
			r.state = core.PSPCompleted
			if err := p.save(k, r); err != nil {
				return err
			}
			break
		}
	}
	p.transition(r.txn, core.PSPSubmitted.Code(), core.PSPCompleted.Code())
	return nil
}

func (p *fakePSP) Fire(t core.Timer) error {
	r, ok := p.txns[t.Txn]
	if !ok || r.state.Terminal() {
		return nil
	}
	p.out = r.pay
	p.send(&p.out)
	p.env.Clock.Arm(fakePollEvery, t)
	return nil
}

// fakeSwitch -----------------------------------------------------------------

type fakeSwitch struct {
	fakeBase
	txns map[core.TxnID]*swRec
}

type swRec struct {
	state   core.SwitchState
	reserve core.Message
}

func newFakeSwitch(env core.Env) (core.Actor, error) {
	return &fakeSwitch{fakeBase: fakeBase{env: env}, txns: map[core.TxnID]*swRec{}}, nil
}

func reserveFor(txn core.TxnID, amount core.Paise, payer core.AccountID) core.Message {
	return core.Message{Kind: core.MsgDebitReserve, To: payer.Bank(), ID: core.MsgIDFor(txn, core.StepReserve),
		Txn: txn, Amount: amount, Payer: payer}
}

func (w *fakeSwitch) Recover() error {
	return w.env.Store.Load(func(k core.Key, v []byte) error {
		le := binary.LittleEndian
		txn := core.TxnID(k.ID)
		r := &swRec{state: core.SwitchState(le.Uint64(v)),
			reserve: reserveFor(txn, core.Paise(le.Uint64(v[8:])), core.AccountID(le.Uint64(v[16:])))}
		w.txns[txn] = r
		if !r.state.Terminal() {
			w.env.Clock.Arm(w.env.Config.RetryBase, core.Timer{Txn: txn, Kind: core.TimerRetry})
		}
		return nil
	})
}

func (w *fakeSwitch) Handle(m *core.Message) error {
	if m.Kind == core.MsgPay {
		return w.pay(m)
	}
	if m.Kind == core.MsgReserveReply {
		return w.reserved(m)
	}
	return nil
}

func (w *fakeSwitch) pay(m *core.Message) error {
	r, ok := w.txns[m.Txn]
	if !ok {
		r = &swRec{state: core.SwitchInitiated, reserve: reserveFor(m.Txn, m.Amount, m.Payer)}
		if err := w.put(core.SpaceTxn, uint64(m.Txn), uint64(r.state), uint64(m.Amount), uint64(m.Payer)); err != nil {
			return err
		}
		w.txns[m.Txn] = r
		w.transition(m.Txn, 0, r.state.Code())
		w.out = r.reserve
		w.send(&w.out)
		w.env.Clock.Arm(w.env.Config.RetryBase, core.Timer{Txn: m.Txn, Kind: core.TimerRetry})
	}
	w.out = core.Message{Kind: core.MsgStatusReply, To: core.NodePSP, ID: m.ID, Txn: m.Txn, Status: r.state.Status()}
	w.send(&w.out)
	return nil
}

func (w *fakeSwitch) reserved(m *core.Message) error {
	r, ok := w.txns[m.Txn]
	if !ok || r.state != core.SwitchInitiated {
		return nil
	}
	if err := w.put(core.SpaceTxn, uint64(m.Txn), uint64(core.SwitchCompleted), uint64(r.reserve.Amount), uint64(r.reserve.Payer)); err != nil {
		return err
	}
	r.state = core.SwitchCompleted
	w.transition(m.Txn, core.SwitchInitiated.Code(), core.SwitchCompleted.Code())
	return nil
}

func (w *fakeSwitch) Fire(t core.Timer) error {
	r, ok := w.txns[t.Txn]
	if !ok || r.state.Terminal() {
		return nil
	}
	w.out = r.reserve
	w.send(&w.out)
	w.env.Clock.Arm(w.env.Config.RetryBase, t)
	return nil
}

// fakeBank -------------------------------------------------------------------

type fakeBank struct{ fakeBase }

func newFakeBank(env core.Env) (core.Actor, error) { return &fakeBank{fakeBase{env: env}}, nil }

func (b *fakeBank) Recover() error { return nil }

func (b *fakeBank) Handle(m *core.Message) error {
	if m.Kind != core.MsgDebitReserve {
		return nil
	}
	if err := b.put(core.SpaceInbox, uint64(m.ID), uint64(m.Txn)); err != nil {
		return err
	}
	b.out = core.Message{Kind: core.MsgReserveReply, To: m.From, ID: m.ID, Txn: m.Txn, Result: core.ResultReserved}
	b.send(&b.out)
	return nil
}

func (b *fakeBank) Fire(core.Timer) error { return nil }

func fakeRoles() Roles {
	return Roles{PSP: newFakePSP, Switch: newFakeSwitch, Bank: newFakeBank}
}

// fakeMonitor ----------------------------------------------------------------

// fakeMonitor records what the simulator feeds it. It is settled once every
// transaction submitted at the PSP has completed there.
type fakeMonitor struct {
	events    uint64
	lastSeq   uint64
	badSeq    bool
	kinds     map[core.EventKind]int
	submitted map[core.TxnID]bool
	completed map[core.TxnID]bool
	audits    int
	finals    int
	nilViews  int
	violateAt uint64 // report a violation once this many events were seen
	violation *core.Violation
	settledAt int // Settled calls, for tests
	phases    []core.Phase
	evs       []core.Event
}

func newFakeMonitor() *fakeMonitor {
	return &fakeMonitor{kinds: map[core.EventKind]int{}, submitted: map[core.TxnID]bool{}, completed: map[core.TxnID]bool{}}
}

func (m *fakeMonitor) Observe(e *core.Event) {
	m.events++
	m.evs = append(m.evs, *e)
	if e.Seq != m.lastSeq+1 {
		m.badSeq = true
	}
	m.lastSeq = e.Seq
	m.kinds[e.Kind]++
	switch {
	case e.Kind == core.EvTransition && e.Node == core.NodePSP && e.StateTo == core.PSPSubmitted.Code():
		m.submitted[e.Txn] = true
	case e.Kind == core.EvTransition && e.Node == core.NodePSP && e.StateTo == core.PSPCompleted.Code():
		m.completed[e.Txn] = true
	case e.Kind == core.EvPhase:
		m.phases = append(m.phases, core.Phase(e.Result))
	}
	if m.violateAt != 0 && m.events >= m.violateAt && m.violation == nil {
		m.violation = &core.Violation{Invariant: core.InvI4, Seq: e.Seq, Time: e.Time, Node: e.Node, Txn: 7, Amount: 99}
	}
}

func (m *fakeMonitor) Violation() *core.Violation { return m.violation }

func (m *fakeMonitor) Settled() bool {
	m.settledAt++
	for t := range m.submitted {
		if !m.completed[t] {
			return false
		}
	}
	return true
}

func (m *fakeMonitor) Audit(v Views) {
	m.audits++
	if v.PSP == nil || v.Switch == nil {
		m.nilViews++
	}
}

func (m *fakeMonitor) Final(Views) { m.finals++ }

// quietMonitor does nothing and never settles; benchmarks use it.
type quietMonitor struct{}

func (quietMonitor) Observe(*core.Event)        {}
func (quietMonitor) Violation() *core.Violation { return nil }
func (quietMonitor) Settled() bool              { return false }
func (quietMonitor) Audit(Views)                {}
func (quietMonitor) Final(Views)                {}

// hashRecorder hashes every recorded event's fields.
type hashRecorder struct {
	h    hash.Hash
	buf  []byte
	n    int
	evs  []core.Event
	keep bool
}

func newHashRecorder(keep bool) *hashRecorder { return &hashRecorder{h: sha256.New(), keep: keep} }

func (r *hashRecorder) Observe(e *core.Event) {
	le := binary.LittleEndian
	b := r.buf[:0]
	for _, v := range []uint64{e.Seq, uint64(e.Time), e.Cause, uint64(e.Txn), uint64(e.MsgID),
		uint64(e.Amount), uint64(e.Account), uint64(e.Account2)} {
		b = le.AppendUint64(b, v)
	}
	b = append(b, byte(e.Kind), byte(e.Node), byte(e.Peer), byte(e.Msg), byte(e.StateFrom),
		byte(e.StateTo), byte(e.Result), e.Flags)
	r.buf = b
	r.h.Write(b)
	r.n++
	if r.keep {
		r.evs = append(r.evs, *e)
	}
}

func (r *hashRecorder) sum() [32]byte {
	var out [32]byte
	copy(out[:], r.h.Sum(nil))
	return out
}

// fnvStateHash implements the state hash of docs/TRACE_FORMAT.md.
func fnvStateHash(stores []core.Storage) uint64 {
	var b []byte
	for i, s := range stores {
		b = append(b, byte(i))
		_ = s.Load(func(k core.Key, v []byte) error {
			b = k.AppendKey(b)
			b = binary.LittleEndian.AppendUint32(b, uint32(len(v)))
			b = append(b, v...)
			return nil
		})
		_ = s.Journal(func(_ uint64, rec []byte) error {
			b = binary.LittleEndian.AppendUint32(b, uint32(len(rec)))
			b = append(b, rec...)
			return nil
		})
	}
	return core.FNV1a64(b)
}
