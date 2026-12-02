package switching

import "github.com/shAsh-cy/switchyard/internal/core"

// This file holds the switch state table of docs/PROTOCOL.md §4: which result
// each state waits for, where it leads, and which request each state keeps
// outstanding.

// expect describes the result a reply kind answers: the step whose msg_id it
// must carry and which side's bank must send it.
type expect struct {
	step  core.Step
	payee bool // sent by the payee's bank rather than the payer's
}

func expectFor(k core.MsgKind) (expect, bool) {
	switch k {
	case core.MsgReserveReply:
		return expect{step: core.StepReserve}, true
	case core.MsgCommitReply:
		return expect{step: core.StepCommit}, true
	case core.MsgVoidReply:
		return expect{step: core.StepVoid}, true
	case core.MsgCreditReply:
		return expect{step: core.StepCredit, payee: true}, true
	case core.MsgCancelReply:
		return expect{step: core.StepCancel, payee: true}, true
	case core.MsgNone, core.MsgClientPay, core.MsgClientStatus, core.MsgClientReply,
		core.MsgPay, core.MsgStatus, core.MsgStatusReply,
		core.MsgDebitReserve, core.MsgDebitCommit, core.MsgDebitVoid,
		core.MsgCredit, core.MsgCreditCancel, core.MsgOpenAccount, core.MsgOpenReply:
	}
	return expect{}, false
}

// fenced reports whether m is the reply to the request that t's step names:
// it must carry exactly MsgIDFor(txn, step) and come from the right bank.
func fenced(t *txn, m *core.Message) bool {
	e, ok := expectFor(m.Kind)
	if !ok {
		return true
	}
	bank := t.payer.Bank()
	if e.payee {
		bank = t.payee.Bank()
	}
	return m.ID != core.MsgIDFor(m.Txn, e.step) || m.From != bank
}

// onResult returns the state that result m moves t to, or false if the state
// does not accept it. Only the two late credit results in CREDIT_UNCERTAIN
// are accepted outside the state that sent the request.
func onResult(s core.SwitchState, m *core.Message) (core.SwitchState, bool) {
	switch m.Kind {
	case core.MsgReserveReply:
		return onReserve(s, m.Result)
	case core.MsgCreditReply:
		if s != core.SwitchDebitReserved && s != core.SwitchCreditUncertain {
			return s, false
		}
		return pick(m.Result, core.ResultCredited, core.SwitchCreditPosted, core.ResultDeclined, core.SwitchReversalPending)
	case core.MsgCancelReply:
		if s != core.SwitchCreditUncertain {
			return s, false
		}
		return pick(m.Result, core.ResultAlreadyCredited, core.SwitchCreditPosted, core.ResultCancelled, core.SwitchReversalPending)
	case core.MsgCommitReply:
		if s != core.SwitchCreditPosted {
			return s, false
		}
		return only(m.Result, core.ResultCommitted, core.SwitchCompleted)
	case core.MsgVoidReply:
		if s != core.SwitchReversalPending {
			return s, false
		}
		return only(m.Result, core.ResultVoided, core.SwitchReversed)
	case core.MsgNone, core.MsgClientPay, core.MsgClientStatus, core.MsgClientReply,
		core.MsgPay, core.MsgStatus, core.MsgStatusReply,
		core.MsgDebitReserve, core.MsgDebitCommit, core.MsgDebitVoid,
		core.MsgCredit, core.MsgCreditCancel, core.MsgOpenAccount, core.MsgOpenReply:
	}
	return s, false
}

// onReserve is the reserve-result column. Mutation M04 accepts a late
// RESERVED in REVERSAL_PENDING here.
func onReserve(s core.SwitchState, r core.Result) (core.SwitchState, bool) {
	if s != core.SwitchInitiated {
		return s, false
	}
	return pick(r, core.ResultReserved, core.SwitchDebitReserved, core.ResultDeclined, core.SwitchFailed)
}

// pick maps one of two expected results to its next state.
func pick(r, r1 core.Result, s1 core.SwitchState, r2 core.Result, s2 core.SwitchState) (core.SwitchState, bool) {
	if r == r1 {
		return s1, true
	}
	return only(r, r2, s2)
}

// only maps the single expected result to its next state.
func only(r, want core.Result, next core.SwitchState) (core.SwitchState, bool) {
	if r != want {
		return core.SwitchNone, false
	}
	return next, true
}

// request builds the request that state s keeps outstanding for t, or a
// message of kind MsgNone for a terminal state.
func request(id core.TxnID, t *txn, s core.SwitchState) core.Message {
	m := core.Message{
		Txn:    id,
		From:   core.NodeSwitch,
		Tenant: t.tenant,
		Amount: t.amount,
		Payer:  t.payer,
		Payee:  t.payee,
	}
	var step core.Step
	switch s {
	case core.SwitchInitiated:
		m.Kind, step, m.To = core.MsgDebitReserve, core.StepReserve, t.payer.Bank()
	case core.SwitchDebitReserved:
		m.Kind, step, m.To = core.MsgCredit, core.StepCredit, t.payee.Bank()
	case core.SwitchCreditUncertain:
		m.Kind, step, m.To = core.MsgCreditCancel, core.StepCancel, t.payee.Bank()
	case core.SwitchCreditPosted:
		m.Kind, step, m.To = core.MsgDebitCommit, core.StepCommit, t.payer.Bank()
	case core.SwitchReversalPending:
		m.Kind, step, m.To = core.MsgDebitVoid, core.StepVoid, t.payer.Bank()
	case core.SwitchNone, core.SwitchCompleted, core.SwitchFailed, core.SwitchReversed:
		return core.Message{}
	}
	m.ID = core.MsgIDFor(id, step)
	return m
}

// deadline returns the deadline timer that state s arms on entry.
func deadline(s core.SwitchState, cfg *core.Config) (core.TimerKind, core.Duration) {
	switch s {
	case core.SwitchInitiated:
		return core.TimerReserveDeadline, cfg.ReserveDeadline
	case core.SwitchDebitReserved:
		return core.TimerCreditDeadline, cfg.CreditDeadline
	case core.SwitchNone, core.SwitchCreditUncertain, core.SwitchCreditPosted, core.SwitchReversalPending,
		core.SwitchCompleted, core.SwitchFailed, core.SwitchReversed:
	}
	return core.TimerNone, 0
}

// onDeadline returns the state a deadline timer moves s to, or false if the
// timer no longer applies.
func onDeadline(s core.SwitchState, k core.TimerKind) (core.SwitchState, bool) {
	switch {
	case k == core.TimerReserveDeadline && s == core.SwitchInitiated:
		return core.SwitchReversalPending, true
	case k == core.TimerCreditDeadline && s == core.SwitchDebitReserved:
		return core.SwitchCreditUncertain, true
	}
	return s, false
}
