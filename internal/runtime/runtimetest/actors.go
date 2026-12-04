package runtimetest

import (
	"encoding/binary"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// Factories returns fake PSP, switch, and bank factories.
func Factories() (psp, sw, bank core.Factory) {
	psp = func(env core.Env) (core.Actor, error) {
		return &FakePSP{env: env, byKey: map[core.IdemKey]*pspReq{}, byTxn: map[core.TxnID]*pspReq{}}, nil
	}
	sw = func(env core.Env) (core.Actor, error) {
		return &FakeSwitch{env: env, txns: map[core.TxnID]*swTxn{}}, nil
	}
	bank = func(env core.Env) (core.Actor, error) {
		return &FakeBank{env: env, accts: map[core.AccountID]*fakeAcct{}, debits: map[core.TxnID]*fakeDebit{}}, nil
	}
	return psp, sw, bank
}

// persist writes one small record so that every step goes through
// Storage.Update, as the real actors do.
func persist(env *core.Env, space core.Space, id uint64, v uint64) error {
	var b core.Batch
	b.Put(core.Key{Space: space, ID: id}, binary.LittleEndian.AppendUint64(nil, v))
	return env.Store.Update(&b)
}

func transition(env *core.Env, txn core.TxnID, from, to core.StateCode) {
	env.Observer.Observe(&core.Event{Kind: core.EvTransition, Node: env.Node, Txn: txn, StateFrom: from, StateTo: to})
}

// FakePSP accepts ClientPay, sends Pay with the client key copied in, and
// reports the terminal status the switch pushes back.
type FakePSP struct {
	env   core.Env
	byKey map[core.IdemKey]*pspReq
	byTxn map[core.TxnID]*pspReq
}

type pspReq struct {
	key   core.IdemKey
	fp    core.Fingerprint
	txn   core.TxnID
	state core.PSPState
}

// Recover implements core.Actor.
func (p *FakePSP) Recover() error { return nil }

// Fire implements core.Actor.
func (p *FakePSP) Fire(core.Timer) error { return nil }

// Handle implements core.Actor.
func (p *FakePSP) Handle(m *core.Message) error {
	if m.Kind == core.MsgClientPay {
		return p.pay(m)
	}
	if m.Kind == core.MsgStatusReply {
		return p.status(m)
	}
	if m.Kind == core.MsgClientStatus {
		p.clientStatus(m)
	}
	return nil
}

func (p *FakePSP) pay(m *core.Message) error {
	if r, ok := p.byKey[m.Key]; ok {
		if r.fp != m.Fingerprint {
			// As the real PSP, the refusal carries the request's
			// fingerprint and no transaction.
			p.env.Net.Send(&core.Message{ID: m.ID, Kind: core.MsgClientReply, From: p.env.Node,
				To: core.NodeClient, Key: m.Key, Fingerprint: m.Fingerprint, Status: core.StatusRejected})
			return nil
		}
		p.reply(r, pspStatus(r.state))
		return nil
	}
	r := &pspReq{key: m.Key, fp: m.Fingerprint, txn: p.env.IDs.NextTxn(), state: core.PSPSubmitted}
	if err := persist(&p.env, core.SpaceIdem, uint64(r.key), uint64(r.txn)); err != nil {
		return err
	}
	p.byKey[r.key], p.byTxn[r.txn] = r, r
	transition(&p.env, r.txn, core.PSPNone.Code(), r.state.Code())
	pay := *m
	pay.ID, pay.Txn, pay.Kind, pay.From, pay.To = core.MsgIDFor(r.txn, core.StepPay), r.txn, core.MsgPay, p.env.Node, core.NodeSwitch
	p.env.Net.Send(&pay)
	return nil
}

func (p *FakePSP) status(m *core.Message) error {
	r, ok := p.byTxn[m.Txn]
	if !ok || r.state.Terminal() || !m.Status.Terminal() {
		return nil
	}
	next := pspStateFor(m.Status)
	if err := persist(&p.env, core.SpaceIdem, uint64(r.key), uint64(next)); err != nil {
		return err
	}
	transition(&p.env, r.txn, r.state.Code(), next.Code())
	r.state = next
	p.reply(r, m.Status)
	return nil
}

// clientStatus answers a ClientStatus with the status of the key's record,
// or UNKNOWN with the request's fingerprint if there is none.
func (p *FakePSP) clientStatus(m *core.Message) {
	if r, ok := p.byKey[m.Key]; ok {
		p.reply(r, pspStatus(r.state))
		return
	}
	p.env.Net.Send(&core.Message{ID: m.ID, Kind: core.MsgClientReply, From: p.env.Node,
		To: core.NodeClient, Key: m.Key, Fingerprint: m.Fingerprint, Status: core.StatusUnknown})
}

func (p *FakePSP) reply(r *pspReq, st core.PaymentStatus) {
	p.env.Net.Send(&core.Message{ID: core.MsgID(r.key), Txn: r.txn, Kind: core.MsgClientReply, From: p.env.Node,
		To: core.NodeClient, Key: r.key, Fingerprint: r.fp, Status: st})
}

func pspStateFor(st core.PaymentStatus) core.PSPState {
	switch st {
	case core.StatusCompleted:
		return core.PSPCompleted
	case core.StatusFailed:
		return core.PSPFailed
	case core.StatusReversed:
		return core.PSPReversed
	case core.StatusUnknown, core.StatusPending, core.StatusRejected:
	}
	return core.PSPPending
}

// pspStatus maps a PSP state to the status reported to the client.
func pspStatus(s core.PSPState) core.PaymentStatus {
	switch s {
	case core.PSPCompleted:
		return core.StatusCompleted
	case core.PSPFailed:
		return core.StatusFailed
	case core.PSPReversed:
		return core.StatusReversed
	case core.PSPNone, core.PSPSubmitted, core.PSPPending:
	}
	return core.StatusPending
}
