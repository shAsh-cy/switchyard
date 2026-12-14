package invariant

import (
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
)

func TestI5SwitchLeavesTerminalState(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.complete(p)
	h.switchTo(p.txn, core.SwitchReversed)
	v := h.expect(core.InvI5, "Switch moved txn 1 out of terminal state COMPLETED to REVERSED")
	if v.Node != core.NodeSwitch || v.Txn != 1 {
		t.Fatalf("violation fields = %+v", v)
	}
}

func TestI5PSPLeavesTerminalState(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.complete(p)
	h.pspTo(p.txn, p.key, p.fp, core.PSPPending)
	h.expect(core.InvI5, "PSP moved txn 1 out of terminal state PSP_COMPLETED to PSP_PENDING")
}

func TestI5PSPReportsBeforeSwitch(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.submit(p)
	h.reserve(p)
	h.clientReply(core.MsgID(p.txn), p.key, p.txn, core.StatusCompleted)
	h.expect(core.InvI5, "PSP reported COMPLETED for txn 1 while the switch is at DEBIT_RESERVED")
}

func TestI5PSPReportsOtherOutcome(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.reverse(p)
	h.clientReply(core.MsgID(p.txn), p.key, p.txn, core.StatusCompleted)
	h.expect(core.InvI5, "PSP reported COMPLETED for txn 1 but the switch decided REVERSED at REVERSED")
}

func TestI5PendingReplyIsAllowed(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.submit(p)
	h.clientReply(core.MsgID(p.txn), p.key, p.txn, core.StatusPending)
	h.complete(pay(2, 1_00))
	h.audit()
	h.expectNone()
}

func TestI5AuditSwitchStateDisagrees(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.complete(p)
	h.switches[p.txn] = core.SwitchReversed
	h.audit()
	h.expect(core.InvI5, "Switch holds txn 1 at REVERSED but its transitions ended at COMPLETED")
}

func TestI5AuditSwitchListsUnknownTxn(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	h.switches[0] = core.SwitchNone
	h.audit()
	h.expect(core.InvI5, "Switch lists 1 transaction but transitions were observed for 0")
}

func TestI5AuditPSPAheadOfSwitch(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.submit(p)
	h.reserve(p)
	h.pspTo(p.txn, p.key, p.fp, core.PSPCompleted)
	v := h.runAuditor(stableOutcomes{})
	expectFrom(t, v, core.InvI5, "PSP holds txn 1 at PSP_COMPLETED while the switch holds DEBIT_RESERVED")
}

func TestI5AuditPSPStateDisagrees(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.complete(p)
	h.psp[p.key] = pspRec{fp: p.fp, txn: p.txn, st: core.PSPFailed}
	h.audit()
	h.expect(core.InvI5, "PSP holds txn 1 at PSP_FAILED but its transitions ended at PSP_COMPLETED")
}

func TestI6KeyReusedForAnotherTxn(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.complete(p)
	q := pay(2, 1_00)
	q.key = p.key
	h.clientPay(100, q.key, p.fp)
	h.clientReply(100, q.key, q.txn, core.StatusPending)
	h.expect(core.InvI6, "Key 1001 was answered with txn 2 after txn 1")
}

func TestI6DifferentFingerprintNotRejected(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.complete(p)
	h.clientPay(100, p.key, p.fp+1)
	h.clientReply(100, p.key, p.txn, core.StatusCompleted)
	h.expect(core.InvI6, "Key 1001 reused with a different fingerprint was answered COMPLETED instead of REJECTED")
}

func TestI6DifferentFingerprintRejected(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.complete(p)
	h.clientPay(100, p.key, p.fp+1)
	h.clientReply(100, p.key, 0, core.StatusRejected)
	// The same request repeated is answered with the original outcome.
	h.clientPay(101, p.key, p.fp)
	h.clientReply(101, p.key, p.txn, core.StatusCompleted)
	h.audit()
	h.final()
	h.expectNone()
}

func TestI6TerminalStatusChanges(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.submit(p)
	h.clientReply(core.MsgID(p.txn), p.key, p.txn, core.StatusPending)
	h.reserve(p)
	// Answer the client twice with different outcomes, bypassing the I5
	// check by feeding the I6 checker directly.
	var r reporter
	c := &idempotency{}
	for _, st := range []core.PaymentStatus{core.StatusCompleted, core.StatusReversed} {
		e := core.Event{Seq: 1, Kind: core.EvSend, Node: core.NodePSP, Msg: core.MsgClientReply,
			MsgID: 1, Txn: p.txn, Account: core.AccountID(p.key), StateTo: core.StateCode(st)}
		c.observe(&e, &h.m.facts, &r)
	}
	expectFrom(t, r.first, core.InvI6, "Key 1001 was answered REVERSED after COMPLETED")
}

func TestI6AuditFingerprintDisagrees(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.complete(p)
	h.psp[p.key] = pspRec{fp: p.fp + 7, txn: p.txn, st: core.PSPCompleted}
	h.audit()
	h.expect(core.InvI6, "PSP stores fingerprint 5008 for key 1001 but accepted fingerprint 5001")
}

func TestI6AuditTxnDisagrees(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.complete(p)
	h.psp[p.key] = pspRec{fp: p.fp, txn: 2, st: core.PSPCompleted}
	v := h.runAuditor(&idempotency{keys: h.m.checkers[5].(*idempotency).keys})
	expectFrom(t, v, core.InvI6, "PSP maps key 1001 to txn 2 but answered its client with txn 1")
}

func TestI6AuditTwoKeysOneTxn(t *testing.T) {
	h := newHarness(t)
	h.genesis()
	p := pay(1, 500_00)
	h.complete(p)
	h.psp[p.key+1] = pspRec{fp: p.fp, txn: p.txn, st: core.PSPCompleted}
	v := h.runAuditor(&idempotency{})
	expectFrom(t, v, core.InvI6, "Keys 1001 and 1002 both map to txn 1 at the PSP")
}
