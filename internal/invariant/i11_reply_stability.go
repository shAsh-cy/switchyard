package invariant

import (
	"fmt"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// replyStability checks I11: a bank never answers the same request (sender
// and msg_id) two different ways. Every bank reply carries the msg_id of its
// request, so the first reply a bank sends for a msg_id is remembered and
// every later one must match it in kind, result, reason, and amount.
//
// Payment-step replies are keyed by transaction and step: their msg_id is
// MsgIDFor(txn, step), and a reply whose msg_id is not of that form (as with
// mutation M08) names no request the switch made and is not checked.
// OpenReply is keyed by the client's request id.
type replyStability struct {
	steps table[[replySteps]replySig]
	opens table[replySig]
}

// replySteps covers the payment steps a bank answers (StepReserve to
// StepCancel).
const replySteps = int(core.StepCancel) + 1

// replySig is what a reply said.
type replySig struct {
	seen   bool
	bank   core.NodeID
	msg    core.MsgKind
	result core.Result
	reason core.StateCode
	amount core.Paise
}

var bankReplies = [256]bool{
	core.MsgReserveReply: true, core.MsgCreditReply: true, core.MsgCommitReply: true,
	core.MsgVoidReply: true, core.MsgCancelReply: true, core.MsgOpenReply: true,
}

func (c *replyStability) observe(e *core.Event, _ *facts, r *reporter) {
	if e.Kind != core.EvSend || !e.Node.IsBank() || !bankReplies[e.Msg] {
		return
	}
	var prev *replySig
	if e.Msg == core.MsgOpenReply {
		prev = c.opens.at(uint64(e.MsgID))
	} else {
		step := e.MsgID.Step()
		if e.Txn == 0 || e.MsgID != core.MsgIDFor(e.Txn, step) || int(step) >= replySteps {
			return
		}
		prev = &c.steps.at(uint64(e.Txn))[step]
	}
	sig := replySig{seen: true, bank: e.Node, msg: e.Msg, result: e.Result, reason: e.StateFrom, amount: e.Amount}
	switch {
	case !prev.seen:
		*prev = sig
	case prev.bank == e.Node && *prev != sig:
		r.report(atEvent(core.InvI11, e, 0), fmt.Sprintf(
			"%s answered request %d of txn %d with %s %s (reason %s, %s INR) after answering it %s %s (reason %s, %s INR)",
			e.Node, e.MsgID, e.Txn, e.Msg, e.Result, core.Reason(e.StateFrom), e.Amount,
			prev.msg, prev.result, core.Reason(prev.reason), prev.amount))
	}
}
