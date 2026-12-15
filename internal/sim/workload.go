package sim

import "github.com/shAsh-cy/switchyard/internal/core"

// Workload parameters.
const (
	openingMin       = core.Paise(10_000_00)    // 10,000.00 INR
	openingMax       = core.Paise(1_000_000_00) // 1,000,000.00 INR
	normalAmountMax  = core.Paise(5_000_00)     // 5,000.00 INR
	stepMin          = 10 * core.Millisecond
	stepMax          = 100 * core.Millisecond
	burstMin         = 2
	burstMax         = 5
	clientRetryAfter = 4 * core.Second
	clientMaxSends   = 4
	unknownSpan      = 1000 // unknown payees lie this far past the last genesis account
)

// Workload action mix, cumulative parts per million.
const (
	mixNormal       = PPM(470_000)
	mixContention   = mixNormal + 100_000
	mixInsufficient = mixContention + 80_000
	mixUnknownPayee = mixInsufficient + 70_000
	mixDuplicate    = mixUnknownPayee + 80_000
	mixKeyReuse     = mixDuplicate + 60_000
	mixOpen         = mixKeyReuse + 40_000
	mixTenantPay    = mixOpen + 30_000
	mixCrossTenant  = mixTenantPay + 10_000
	// The remainder are intra-bank transfers.
)

// request is one client call: a ClientPay, when it was issued, and whether
// any reply arrived.
type request struct {
	msg     core.Message
	at      core.Time
	sends   int
	replied bool
}

// clientEnv is what the workload needs from the simulator.
type clientEnv interface {
	now() core.Time
	// scheduleItem queues it. It takes a value so that the call through
	// this interface does not move the item to the heap.
	scheduleItem(it item)
	// sendClient sends m from the client node.
	sendClient(m *core.Message)
	// clientViolation reports an I10 violation that the client sees in a
	// reply from node; clientViolationTxn one it finds at the final audit.
	clientViolation(node core.NodeID, amount core.Paise, detail string)
	clientViolationTxn(txn core.TxnID, detail string)
}

// workload is the client (node 0). During the fault phase it issues
// payments and opens accounts for several tenants at random intervals; in
// every phase it retries a request that has had no reply, with the same key,
// until it has sent it clientMaxSends times.
type workload struct {
	env      clientEnv
	r        *Rand
	banks    int
	perBank  int
	accounts []core.AccountSpec
	total    core.Paise
	// limit caps the client payment requests issued (Config.Payments); 0
	// means no cap.
	limit   int
	reqs    []request
	lastKey core.IdemKey
	active  bool
	t       tenantState
	// horizon, when nonzero, limits duplicate and keyReuse to requests
	// issued within it. Nodes that prune forget a key once no message
	// about it has arrived for the retention window, and a key is only
	// honoured that long (docs/adr/0023-prune-settled-records.md).
	horizon core.Duration
}

// genesis draws the opening balance of every customer account.
func (w *workload) genesis() core.Genesis {
	w.t.opened = make(map[core.AccountID]int)
	w.t.cross = make(map[core.IdemKey]bool)
	w.accounts = make([]core.AccountSpec, 0, w.banks*w.perBank)
	for b := range w.banks {
		for a := range w.perBank {
			id := core.NewAccountID(core.BankNode(b), core.FirstCustomerAccount+uint64(a))
			opening := core.Paise(w.r.Range(int64(openingMin), int64(openingMax)))
			w.accounts = append(w.accounts, core.AccountSpec{ID: id, Opening: opening})
			w.total += opening
		}
	}
	return core.Genesis{Accounts: w.accounts}
}

// scheduleStep queues the next workload step.
func (w *workload) scheduleStep() {
	d := drawDuration(w.r, stepMin, stepMax)
	w.env.scheduleItem(item{at: w.env.now().Add(d), kind: itemWorkload})
}

// step issues one workload action and schedules the next. Once the
// payment limit is reached the workload issues nothing new; retries of
// unanswered requests continue.
func (w *workload) step() {
	if !w.active || w.exhausted() {
		return
	}
	w.act(PPM(w.r.Below(uint64(Million))))
	w.scheduleStep()
}

// act runs the action that pick selects from the mix.
func (w *workload) act(pick PPM) {
	switch {
	case pick < mixNormal:
		w.normal()
	case pick < mixContention:
		w.contention()
	case pick < mixInsufficient:
		w.insufficient()
	case pick < mixUnknownPayee:
		w.unknownPayee()
	case pick < mixDuplicate:
		w.duplicate()
	case pick < mixKeyReuse:
		w.keyReuse()
	case pick < mixOpen:
		w.open()
	case pick < mixTenantPay:
		w.tenantPay()
	case pick < mixCrossTenant:
		w.crossTenant()
	default:
		w.intraBank()
	}
}

func (w *workload) account() *core.AccountSpec {
	return &w.accounts[w.r.Below(uint64(len(w.accounts)))]
}

func (w *workload) amount(hi core.Paise) core.Paise {
	return core.Paise(w.r.Range(1, int64(min(hi, core.MaxPaymentAmount))))
}

func (w *workload) normal() {
	payer, payee := w.account(), w.account()
	w.pay(payer.ID, payee.ID, w.amount(normalAmountMax), 0)
}

// contention sends a burst of payments from one payer that together are
// likely to exceed its balance.
func (w *workload) contention() {
	payer := w.account()
	n := int(w.r.Range(burstMin, burstMax))
	const quarter, half = 4, 2
	for range n {
		amount := core.Paise(w.r.Range(int64(payer.Opening/quarter), int64(payer.Opening/half)))
		w.pay(payer.ID, w.account().ID, min(max(amount, 1), core.MaxPaymentAmount), 0)
	}
}

// insufficient pays more than the total money in the system, capped at the
// maximum payment amount.
func (w *workload) insufficient() {
	lo := min(w.total+1, core.MaxPaymentAmount)
	amount := core.Paise(w.r.Range(int64(lo), int64(core.MaxPaymentAmount)))
	w.pay(w.account().ID, w.account().ID, amount, 0)
}

// unknownPayee pays an account number that no bank opened.
func (w *workload) unknownPayee() {
	bank := core.BankNode(int(w.r.Below(uint64(w.banks))))
	number := core.FirstCustomerAccount + uint64(w.perBank) + w.r.Below(unknownSpan)
	w.pay(w.account().ID, core.NewAccountID(bank, number), w.amount(normalAmountMax), 0)
}

// intraBank pays between two different accounts of one bank, or between
// an account and itself when banks hold a single account.
func (w *workload) intraBank() {
	payer := w.account()
	n := uint64(w.perBank)
	idx := payer.ID.Number() - core.FirstCustomerAccount
	if n > 1 {
		idx = (idx + 1 + w.r.Below(n-1)) % n
	}
	payee := core.NewAccountID(payer.ID.Bank(), core.FirstCustomerAccount+idx)
	w.pay(payer.ID, payee, w.amount(normalAmountMax), 0)
}

// recent returns the index of the first request issued within the
// horizon, or 0 when there is none.
func (w *workload) recent() int {
	if w.horizon == 0 {
		return 0
	}
	since := w.env.now().Add(-w.horizon)
	lo, hi := 0, len(w.reqs)
	for lo < hi {
		mid := int(uint(lo+hi) >> 1)
		if w.reqs[mid].at < since {
			lo = mid + 1
		} else {
			hi = mid
		}
	}
	return lo
}

// earlier picks an earlier request issued within the horizon.
func (w *workload) earlier() (core.Message, bool) {
	lo := w.recent()
	if lo == len(w.reqs) {
		return core.Message{}, false
	}
	return w.reqs[lo+int(w.r.Below(uint64(len(w.reqs)-lo)))].msg, true
}

// duplicate repeats an earlier request: same key, same payload.
func (w *workload) duplicate() {
	prev, ok := w.earlier()
	if !ok {
		w.normal()
		return
	}
	w.issue(&prev)
}

// keyReuse reuses an earlier key with a different amount, which the PSP must
// reject.
func (w *workload) keyReuse() {
	prev, ok := w.earlier()
	if !ok {
		w.normal()
		return
	}
	if prev.Amount < core.MaxPaymentAmount {
		prev.Amount++
	} else {
		prev.Amount--
	}
	prev.Fingerprint = fingerprint(prev.Payer, prev.Payee, prev.Amount, prev.Tenant)
	w.issue(&prev)
}

// pay issues a new payment for tenant under a fresh idempotency key.
func (w *workload) pay(payer, payee core.AccountID, amount core.Paise, tenant core.TenantID) {
	w.lastKey++
	m := core.Message{
		Kind: core.MsgClientPay, From: core.NodeClient, To: core.NodePSP,
		Amount: amount, Payer: payer, Payee: payee, Tenant: tenant,
		Key: w.lastKey, Fingerprint: fingerprint(payer, payee, amount, tenant),
	}
	w.issue(&m)
}

// exhausted reports whether the workload has issued Config.Payments
// payment requests.
func (w *workload) exhausted() bool {
	return w.limit > 0 && len(w.reqs) >= w.limit
}

// issue records m as a new request with the next request id, sends it, and
// schedules its retry. Past the payment limit it does nothing, so a burst
// stops at the limit.
func (w *workload) issue(m *core.Message) {
	if w.exhausted() {
		return
	}
	m.ID = core.MsgID(len(w.reqs) + 1)
	w.reqs = append(w.reqs, request{msg: *m, at: w.env.now()})
	w.send(len(w.reqs) - 1)
}

func (w *workload) send(i int) {
	r := &w.reqs[i]
	r.sends++
	w.env.sendClient(&r.msg)
	w.env.scheduleItem(item{at: w.env.now().Add(clientRetryAfter), kind: itemClientRetry, aux2: int64(i)})
}

// retry re-sends request i if it is still unanswered.
func (w *workload) retry(i int) {
	if i < 0 || i >= len(w.reqs) {
		return
	}
	if r := &w.reqs[i]; !r.replied && r.sends < clientMaxSends {
		w.send(i)
	}
}

// receive handles a reply to the client.
func (w *workload) receive(m *core.Message) {
	if m.Kind == core.MsgOpenReply {
		w.receiveOpen(m)
		return
	}
	if m.Kind != core.MsgClientReply {
		return
	}
	if i := int(m.ID) - 1; i >= 0 && i < len(w.reqs) {
		w.reqs[i].replied = true
	}
	if w.horizon > 0 {
		w.checkTenantReply(m)
	}
}

// fingerprintMul spreads the amount over the fingerprint seed: an odd
// multiplier, the FNV-1a 64 prime.
const fingerprintMul = 0x100000001b3

// fingerprint derives a request fingerprint from its payload.
func fingerprint(payer, payee core.AccountID, amount core.Paise, tenant core.TenantID) core.Fingerprint {
	const rot = 32
	h := NewSplitMix64(uint64(payer) ^ (uint64(payee)<<rot | uint64(payee)>>rot) ^ uint64(amount)*fingerprintMul ^
		uint64(tenant)*splitMixMul2)
	return core.Fingerprint(h.Uint64())
}
