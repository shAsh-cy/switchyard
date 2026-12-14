package invariant

import (
	"slices"
	"strings"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/sim"
)

var (
	bank1 = core.BankNode(0)
	bank2 = core.BankNode(1)
)

const opening core.Paise = 1_000_00 // 1,000.00 INR per customer account

func cust(bank core.NodeID, n uint64) core.AccountID { return core.NewAccountID(bank, n) }
func sys(bank core.NodeID, n uint64) core.AccountID  { return core.NewAccountID(bank, n) }

type debitRec struct {
	bank core.NodeID
	st   core.DebitState
	amt  core.Paise
}

type creditRec struct {
	bank core.NodeID
	st   core.CreditState
	amt  core.Paise
}

type pspRec struct {
	fp  core.Fingerprint
	txn core.TxnID
	st  core.PSPState
}

// harness feeds hand-built events to a Monitor and keeps a model of what the
// actors would hold, exposed through fake views. Tests corrupt the model to
// exercise the auditors.
type harness struct {
	t        *testing.T
	m        *Monitor
	seq      uint64
	balances map[core.AccountID]core.Paise
	debits   map[core.TxnID]debitRec
	credits  map[core.TxnID]creditRec
	switches map[core.TxnID]core.SwitchState
	psp      map[core.IdemKey]pspRec
	banks    int
	down     map[int]bool
}

func newHarness(t *testing.T) *harness {
	t.Helper()
	return &harness{
		t: t, m: New(), banks: 2,
		balances: map[core.AccountID]core.Paise{}, debits: map[core.TxnID]debitRec{},
		credits: map[core.TxnID]creditRec{}, switches: map[core.TxnID]core.SwitchState{},
		psp: map[core.IdemKey]pspRec{}, down: map[int]bool{},
	}
}

// emit stamps e and feeds it to the monitor.
func (h *harness) emit(e core.Event) core.Event {
	h.seq++
	e.Seq = h.seq
	e.Time = core.Time(int64(h.seq) * int64(core.Millisecond))
	h.m.Observe(&e)
	return e
}

// genesis opens customer accounts 16 and 17 in both banks.
func (h *harness) genesis() {
	for i := 0; i < h.banks; i++ {
		b := core.BankNode(i)
		for _, n := range []uint64{16, 17} {
			h.post(b, 0, core.MsgOpenAccount, sys(b, core.AcctFunding), cust(b, n), opening)
		}
	}
}

// post emits a posting and applies it to the model ledger.
func (h *harness) post(bank core.NodeID, txn core.TxnID, msg core.MsgKind, from, to core.AccountID, amt core.Paise) core.Event {
	h.balances[from] -= amt
	h.balances[to] += amt
	return h.emit(core.Event{Kind: core.EvPosting, Node: bank, Txn: txn, Msg: msg, Account: from, Account2: to, Amount: amt})
}

func (h *harness) switchTo(txn core.TxnID, to core.SwitchState) core.Event {
	from := h.switches[txn]
	h.switches[txn] = to
	return h.emit(core.Event{Kind: core.EvTransition, Node: core.NodeSwitch, Txn: txn, StateFrom: from.Code(), StateTo: to.Code()})
}

func (h *harness) pspTo(txn core.TxnID, key core.IdemKey, fp core.Fingerprint, to core.PSPState) core.Event {
	from := h.psp[key].st
	h.psp[key] = pspRec{fp: fp, txn: txn, st: to}
	return h.emit(core.Event{Kind: core.EvTransition, Node: core.NodePSP, Txn: txn, StateFrom: from.Code(), StateTo: to.Code()})
}

func (h *harness) clientPay(req core.MsgID, key core.IdemKey, fp core.Fingerprint) core.Event {
	return h.emit(core.Event{Kind: core.EvSend, Node: core.NodeClient, Peer: core.NodePSP, Msg: core.MsgClientPay,
		MsgID: req, Account: core.AccountID(key), Account2: core.AccountID(fp), Amount: 500_00})
}

func (h *harness) clientReply(req core.MsgID, key core.IdemKey, txn core.TxnID, st core.PaymentStatus) core.Event {
	return h.emit(core.Event{Kind: core.EvSend, Node: core.NodePSP, Peer: core.NodeClient, Msg: core.MsgClientReply,
		MsgID: req, Txn: txn, Account: core.AccountID(key), StateTo: core.StateCode(st)})
}

// payment describes one scripted payment.
type payment struct {
	txn    core.TxnID
	key    core.IdemKey
	fp     core.Fingerprint
	payer  core.AccountID
	payee  core.AccountID
	amount core.Paise
}

func pay(txn core.TxnID, amount core.Paise) payment {
	return payment{txn: txn, key: core.IdemKey(1000 + txn), fp: core.Fingerprint(5000 + txn),
		payer: cust(bank1, 16), payee: cust(bank2, 17), amount: amount}
}

// submit runs the client and PSP steps that create the payment.
func (h *harness) submit(p payment) {
	h.clientPay(core.MsgID(p.txn), p.key, p.fp)
	h.pspTo(p.txn, p.key, p.fp, core.PSPSubmitted)
	h.switchTo(p.txn, core.SwitchInitiated)
}

// reserve posts and records the reserve at the remitter.
func (h *harness) reserve(p payment) {
	rb := p.payer.Bank()
	h.post(rb, p.txn, core.MsgDebitReserve, p.payer, sys(rb, core.AcctHolds), p.amount)
	h.debits[p.txn] = debitRec{bank: rb, st: core.DebitReserved, amt: p.amount}
	h.switchTo(p.txn, core.SwitchDebitReserved)
}

// finish moves the PSP to the terminal state and answers the client.
func (h *harness) finish(p payment, sw core.SwitchState, ps core.PSPState) {
	h.switchTo(p.txn, sw)
	h.pspTo(p.txn, p.key, p.fp, ps)
	h.clientReply(core.MsgID(p.txn), p.key, p.txn, sw.Status())
}

// complete runs a payment to COMPLETED.
func (h *harness) complete(p payment) {
	h.submit(p)
	h.reserve(p)
	bb, rb := p.payee.Bank(), p.payer.Bank()
	h.post(bb, p.txn, core.MsgCredit, sys(bb, core.AcctReceivable), p.payee, p.amount)
	h.credits[p.txn] = creditRec{bank: bb, st: core.CreditApplied, amt: p.amount}
	h.switchTo(p.txn, core.SwitchCreditPosted)
	h.post(rb, p.txn, core.MsgDebitCommit, sys(rb, core.AcctHolds), sys(rb, core.AcctPayable), p.amount)
	h.debits[p.txn] = debitRec{bank: rb, st: core.DebitCommitted, amt: p.amount}
	h.finish(p, core.SwitchCompleted, core.PSPCompleted)
}

// reverse runs a payment whose credit is declined to REVERSED.
func (h *harness) reverse(p payment) {
	h.submit(p)
	h.reserve(p)
	h.credits[p.txn] = creditRec{bank: p.payee.Bank(), st: core.CreditDeclined, amt: p.amount}
	h.switchTo(p.txn, core.SwitchReversalPending)
	rb := p.payer.Bank()
	h.post(rb, p.txn, core.MsgDebitVoid, sys(rb, core.AcctHolds), p.payer, p.amount)
	h.debits[p.txn] = debitRec{bank: rb, st: core.DebitVoided, amt: p.amount}
	h.finish(p, core.SwitchReversed, core.PSPReversed)
}

// fail runs a payment whose reserve is declined to FAILED.
func (h *harness) fail(p payment) {
	h.submit(p)
	h.debits[p.txn] = debitRec{bank: p.payer.Bank(), st: core.DebitDeclined, amt: p.amount}
	h.finish(p, core.SwitchFailed, core.PSPFailed)
}

func (h *harness) views() sim.Views {
	v := sim.Views{PSP: fakePSP{h}, Switch: fakeSwitch{h}}
	for i := 0; i < h.banks; i++ {
		if h.down[i] {
			v.Banks = append(v.Banks, nil)
			continue
		}
		v.Banks = append(v.Banks, fakeBank{h, core.BankNode(i)})
	}
	return v
}

func (h *harness) audit() { h.m.Audit(h.views()) }

// runAuditor runs one auditor alone against the current views and facts and
// returns what it reports, so that each auditor can be tested even where an
// earlier auditor would report first.
func (h *harness) runAuditor(a auditor) *core.Violation {
	var s snapshot
	var r reporter
	s.load(h.views(), &h.m.facts)
	a.audit(&s, &h.m.facts, &r)
	return r.first
}

// runFinal runs one quiescence checker alone.
func (h *harness) runFinal(q quiescenceChecker) *core.Violation {
	var s snapshot
	var r reporter
	s.load(h.views(), &h.m.facts)
	q.final(&s, &h.m.facts, &r)
	return r.first
}

// expectFrom asserts that v is a violation of inv whose detail contains want.
func expectFrom(t *testing.T, v *core.Violation, inv core.InvariantID, want string) {
	t.Helper()
	if v == nil {
		t.Fatalf("no violation, want %s %q", inv, want)
	}
	if v.Invariant != inv || !strings.Contains(v.Detail, want) {
		t.Fatalf("violation %s %q, want %s containing %q", v.Invariant, v.Detail, inv, want)
	}
}
func (h *harness) final() { h.m.Final(h.views()) }

// expect asserts that the first violation is of inv and its detail
// contains want.
func (h *harness) expect(inv core.InvariantID, want string) *core.Violation {
	h.t.Helper()
	v := h.m.Violation()
	if v == nil {
		h.t.Fatalf("no violation, want %s %q", inv, want)
	}
	if v.Invariant != inv || !strings.Contains(v.Detail, want) {
		h.t.Fatalf("violation %s %q, want %s containing %q", v.Invariant, v.Detail, inv, want)
	}
	return v
}

func (h *harness) expectNone() {
	h.t.Helper()
	if v := h.m.Violation(); v != nil {
		h.t.Fatalf("unexpected violation %s: %s", v.Invariant, v.Detail)
	}
}

func sortedKeys[K ~uint64, V any](m map[K]V) []K {
	keys := make([]K, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	return keys
}

type fakeBank struct {
	h    *harness
	node core.NodeID
}

func (b fakeBank) Balances(visit func(core.AccountID, core.Paise)) {
	for _, a := range sortedKeys(b.h.balances) {
		if a.Bank() == b.node {
			visit(a, b.h.balances[a])
		}
	}
}

func (b fakeBank) Txns(visit func(core.TxnID, core.DebitState, core.CreditState, core.Paise)) {
	ids := map[core.TxnID]bool{}
	for t, d := range b.h.debits {
		if d.bank == b.node {
			ids[t] = true
		}
	}
	for t, c := range b.h.credits {
		if c.bank == b.node {
			ids[t] = true
		}
	}
	for _, t := range sortedKeys(ids) {
		var d core.DebitState
		var c core.CreditState
		var amt core.Paise
		if r, ok := b.h.debits[t]; ok && r.bank == b.node {
			d, amt = r.st, r.amt
		}
		if r, ok := b.h.credits[t]; ok && r.bank == b.node {
			c, amt = r.st, r.amt
		}
		visit(t, d, c, amt)
	}
}

type fakeSwitch struct{ h *harness }

func (s fakeSwitch) Txns(visit func(core.TxnID, core.SwitchState)) {
	for _, t := range sortedKeys(s.h.switches) {
		visit(t, s.h.switches[t])
	}
}

type fakePSP struct{ h *harness }

func (p fakePSP) Requests(visit func(core.IdemKey, core.Fingerprint, core.TxnID, core.PSPState)) {
	for _, k := range sortedKeys(p.h.psp) {
		r := p.h.psp[k]
		visit(k, r.fp, r.txn, r.st)
	}
}
