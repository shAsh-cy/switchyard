package invariant

import (
	"fmt"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// keyFact is what the PSP's replies have bound to one idempotency key.
type keyFact struct {
	fp      core.Fingerprint
	txn     core.TxnID
	status  core.PaymentStatus // last terminal status answered, or zero
	bound   bool               // a non-REJECTED reply carried a txn
	fpKnown bool               // the bound request's fingerprint is known
}

// requestFact is one client request, indexed by its MsgID, so that a reply,
// which carries the request's MsgID, can be matched to the fingerprint it
// answers.
type requestFact struct {
	fp  core.Fingerprint
	pay bool // ClientPay; ClientStatus requests carry no fingerprint to compare
}

// keyOwner records which key a transaction belongs to in the PSP view.
type keyOwner struct {
	key  core.IdemKey
	seen bool
}

// idempotency checks I6: one idempotency key maps to one transaction and one
// result, and reuse with a different fingerprint is always rejected.
//
// A key is bound by the first non-REJECTED reply that carries a txn: the
// fingerprint of the request that reply answers and the txn become the key's
// binding. Binding at the reply rather than at the first request keeps the
// check correct when the PSP crashes before committing a request.
type idempotency struct {
	keys     table[keyFact]
	requests table[requestFact]
	owners   table[keyOwner]
}

func (c *idempotency) observe(e *core.Event, _ *facts, r *reporter) {
	if e.Kind != core.EvSend {
		return
	}
	switch e.Msg {
	case core.MsgClientPay, core.MsgClientStatus:
		*c.requests.at(uint64(e.MsgID)) = requestFact{fp: core.Fingerprint(e.Account2), pay: e.Msg == core.MsgClientPay}
	case core.MsgClientReply:
		c.onReply(e, r)
	case core.MsgNone, core.MsgPay, core.MsgStatus, core.MsgStatusReply, core.MsgDebitReserve,
		core.MsgReserveReply, core.MsgDebitCommit, core.MsgCommitReply, core.MsgDebitVoid,
		core.MsgVoidReply, core.MsgCredit, core.MsgCreditReply, core.MsgCreditCancel,
		core.MsgCancelReply, core.MsgOpenAccount, core.MsgOpenReply:
	}
}

func (c *idempotency) onReply(e *core.Event, r *reporter) {
	status := core.PaymentStatus(e.StateTo)
	if status == core.StatusRejected || status == core.StatusUnknown {
		return
	}
	key := core.IdemKey(e.Account)
	var req requestFact
	if p := c.requests.get(uint64(e.MsgID)); p != nil {
		req = *p
	}
	k := c.keys.at(uint64(key))
	switch {
	case !k.bound:
		if e.Txn != 0 {
			k.bound, k.txn = true, e.Txn
		}
	case e.Txn != 0 && e.Txn != k.txn:
		r.report(atEvent(core.InvI6, e, 0), fmt.Sprintf(
			"Key %d was answered with txn %d after txn %d", key, e.Txn, k.txn))
	case req.pay && k.fpKnown && req.fp != k.fp:
		r.report(atEvent(core.InvI6, e, 0), fmt.Sprintf(
			"Key %d reused with a different fingerprint was answered %s instead of REJECTED", key, status))
	case status.Terminal() && k.status.Terminal() && status != k.status:
		r.report(atEvent(core.InvI6, e, 0), fmt.Sprintf(
			"Key %d was answered %s after %s", key, status, k.status))
	}
	if k.bound && req.pay && !k.fpKnown {
		k.fp, k.fpKnown = req.fp, true
	}
	if status.Terminal() {
		k.status = status
	}
}

func (c *idempotency) audit(s *snapshot, f *facts, r *reporter) {
	if s.views.PSP == nil {
		return
	}
	c.owners.reset()
	s.views.PSP.Requests(func(key core.IdemKey, fp core.Fingerprint, t core.TxnID, _ core.PSPState) {
		if r.failed() {
			return
		}
		if k := c.keys.get(uint64(key)); k != nil && k.bound {
			compareBinding(key, fp, t, k, f, r)
		}
		if t == 0 {
			return
		}
		owner := c.owners.at(uint64(t))
		if owner.seen && owner.key != key {
			r.report(atAudit(core.InvI6, f, core.NodePSP, t, 0), fmt.Sprintf(
				"Keys %d and %d both map to txn %d at the PSP", owner.key, key, t))
		}
		*owner = keyOwner{key: key, seen: true}
	})
}

// compareBinding checks one PSP record against the key's binding.
func compareBinding(key core.IdemKey, fp core.Fingerprint, t core.TxnID, k *keyFact, f *facts, r *reporter) {
	if k.txn != t {
		r.report(atAudit(core.InvI6, f, core.NodePSP, t, 0), fmt.Sprintf(
			"PSP maps key %d to txn %d but answered its client with txn %d", key, t, k.txn))
	} else if k.fpKnown && k.fp != fp {
		r.report(atAudit(core.InvI6, f, core.NodePSP, t, 0), fmt.Sprintf(
			"PSP stores fingerprint %d for key %d but accepted fingerprint %d", fp, key, k.fp))
	}
}
