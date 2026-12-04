package invariant

import (
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// reply is a bank reply send event for txn's step.
func reply(bank core.NodeID, txn core.TxnID, step core.Step, kind core.MsgKind, r core.Result, why core.Reason) core.Event {
	return core.Event{
		Kind: core.EvSend, Node: bank, Peer: core.NodeSwitch, Txn: txn, MsgID: core.MsgIDFor(txn, step),
		Msg: kind, Result: r, StateFrom: core.StateCode(why), Amount: 500_00,
	}
}

func TestI11ReplyChangesResult(t *testing.T) {
	h := newHarness(t)
	h.emit(reply(bank1, 1, core.StepReserve, core.MsgReserveReply, core.ResultReserved, core.ReasonNone))
	h.emit(reply(bank1, 1, core.StepReserve, core.MsgReserveReply, core.ResultDeclined, core.ReasonInsufficientFunds))
	h.expect(core.InvI11, "bank1 answered request 258 of txn 1 with ReserveReply DECLINED (reason INSUFFICIENT_FUNDS, "+
		"500.00 INR) after answering it ReserveReply RESERVED (reason NONE, 500.00 INR)")
}

func TestI11ReplyChangesReason(t *testing.T) {
	h := newHarness(t)
	h.emit(reply(bank2, 1, core.StepCredit, core.MsgCreditReply, core.ResultDeclined, core.ReasonUnknownAccount))
	h.emit(reply(bank2, 1, core.StepCredit, core.MsgCreditReply, core.ResultDeclined, core.ReasonTombstoned))
	h.expect(core.InvI11, "bank2 answered request 259 of txn 1 with CreditReply DECLINED (reason TOMBSTONED")
}

func TestI11OpenReplyChanges(t *testing.T) {
	h := newHarness(t)
	open := core.Event{Kind: core.EvSend, Node: bank1, Peer: core.NodeClient, MsgID: 7, Msg: core.MsgOpenReply,
		Result: core.ResultOpened}
	h.emit(open)
	open.Result, open.StateFrom = core.ResultDeclined, core.StateCode(core.ReasonIdemMismatch)
	h.emit(open)
	h.expect(core.InvI11, "bank1 answered request 7 of txn 0 with OpenReply DECLINED")
}

// TestI11StableRepliesPass: identical repeats, replies to other steps or
// other transactions, answers from another bank, and replies whose msg_id
// is not a step id of their transaction (mutation M08) are not violations.
func TestI11StableRepliesPass(t *testing.T) {
	h := newHarness(t)
	first := reply(bank1, 1, core.StepReserve, core.MsgReserveReply, core.ResultReserved, core.ReasonNone)
	h.emit(first)
	h.emit(first)
	h.emit(reply(bank1, 1, core.StepCommit, core.MsgCommitReply, core.ResultCommitted, core.ReasonNone))
	h.emit(reply(bank1, 2, core.StepReserve, core.MsgReserveReply, core.ResultDeclined, core.ReasonInsufficientFunds))
	h.emit(reply(bank2, 1, core.StepReserve, core.MsgReserveReply, core.ResultDeclined, core.ReasonTombstoned))
	fresh := reply(bank1, 1, core.StepReserve, core.MsgReserveReply, core.ResultDeclined, core.ReasonTombstoned)
	fresh.MsgID = 0xfeed
	h.emit(fresh)
	h.expectNone()
}
