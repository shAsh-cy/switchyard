package runtimetest

import "github.com/shAsh-cy/switchyard/internal/core"

// FakeSwitch walks a payment through reserve, credit, and commit or void,
// and pushes the terminal status to the PSP once it is decided, as the
// switch does (COMPLETED at CREDIT_POSTED). It has no deadlines.
type FakeSwitch struct {
	env  core.Env
	txns map[core.TxnID]*swTxn
}

type swTxn struct {
	pay   core.Message
	state core.SwitchState
}

// Recover implements core.Actor.
func (s *FakeSwitch) Recover() error { return nil }

// Fire implements core.Actor.
func (s *FakeSwitch) Fire(core.Timer) error { return nil }

// Handle implements core.Actor.
func (s *FakeSwitch) Handle(m *core.Message) error {
	if m.Kind == core.MsgPay {
		if _, ok := s.txns[m.Txn]; ok {
			return nil
		}
		t := &swTxn{pay: *m}
		s.txns[m.Txn] = t
		return s.move(t, core.SwitchInitiated, core.MsgDebitReserve, core.StepReserve, m.Payer.Bank())
	}
	t, ok := s.txns[m.Txn]
	if !ok {
		return nil
	}
	next, kind, step, to := s.decide(t, m)
	if next == core.SwitchNone {
		return nil
	}
	return s.move(t, next, kind, step, to)
}

// decide returns the next state and request for a bank reply, or
// SwitchNone to ignore it.
func (s *FakeSwitch) decide(t *swTxn, m *core.Message) (core.SwitchState, core.MsgKind, core.Step, core.NodeID) {
	payer, payee := t.pay.Payer.Bank(), t.pay.Payee.Bank()
	switch {
	case t.state == core.SwitchInitiated && m.Kind == core.MsgReserveReply && m.Result == core.ResultReserved:
		return core.SwitchDebitReserved, core.MsgCredit, core.StepCredit, payee
	case t.state == core.SwitchInitiated && m.Kind == core.MsgReserveReply:
		return core.SwitchFailed, core.MsgNone, core.StepNone, 0
	case t.state == core.SwitchDebitReserved && m.Kind == core.MsgCreditReply && m.Result == core.ResultCredited:
		return core.SwitchCreditPosted, core.MsgDebitCommit, core.StepCommit, payer
	case t.state == core.SwitchDebitReserved && m.Kind == core.MsgCreditReply:
		return core.SwitchReversalPending, core.MsgDebitVoid, core.StepVoid, payer
	case t.state == core.SwitchCreditPosted && m.Kind == core.MsgCommitReply:
		return core.SwitchCompleted, core.MsgNone, core.StepNone, 0
	case t.state == core.SwitchReversalPending && m.Kind == core.MsgVoidReply:
		return core.SwitchReversed, core.MsgNone, core.StepNone, 0
	}
	return core.SwitchNone, core.MsgNone, core.StepNone, 0
}

func (s *FakeSwitch) move(t *swTxn, next core.SwitchState, kind core.MsgKind, step core.Step, to core.NodeID) error {
	if err := persist(&s.env, core.SpaceTxn, uint64(t.pay.Txn), uint64(next)); err != nil {
		return err
	}
	transition(&s.env, t.pay.Txn, t.state.Code(), next.Code())
	decided := next.Status().Terminal() && !t.state.Status().Terminal()
	t.state = next
	if kind != core.MsgNone {
		req := t.pay
		req.ID, req.Kind, req.From, req.To = core.MsgIDFor(t.pay.Txn, step), kind, s.env.Node, to
		req.Key, req.Fingerprint = 0, 0
		s.env.Net.Send(&req)
	}
	if decided {
		s.env.Net.Send(&core.Message{ID: core.MsgIDFor(t.pay.Txn, core.StepStatus), Txn: t.pay.Txn,
			Kind: core.MsgStatusReply, From: s.env.Node, To: core.NodePSP, Status: next.Status()})
	}
	return nil
}
