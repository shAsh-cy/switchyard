package sim

import (
	"fmt"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// Account opening and tenant parameters of the workload.
const (
	// tenants is the number of tenants that own opened accounts. Genesis
	// accounts belong to tenant 0.
	tenants = 3
	// openedFirst is the account number of the first opened account, past
	// the genesis accounts and the unknown payees.
	openedFirst = core.FirstCustomerAccount + unknownSpan
	// openMax bounds an opening balance.
	openMax = openingMax
	// repeatOpenPPM sends an identical OpenAccount again with a new
	// request id; conflictOpenPPM sends one with other terms.
	repeatOpenPPM   = PPM(300_000)
	conflictOpenPPM = PPM(200_000)
	// openIDBase separates OpenAccount request ids from payment request ids.
	openIDBase = core.MsgID(1) << 40
)

// openReq is one OpenAccount request and the variant of terms it carries.
type openReq struct {
	msg     core.Message
	sends   int
	replied bool
	variant int // index into workload.variants
}

// variant is one set of terms (account, tenant, opening) that the client
// asked a bank to open an account with.
type variant struct {
	account core.AccountID
	tenant  core.TenantID
	amount  core.Paise
}

// tenantState is what the client knows about opened accounts.
type tenantState struct {
	opens    []openReq
	variants []variant
	// opened maps an account to the variant a bank answered OPENED for,
	// plus one; zero while none was.
	opened map[core.AccountID]int
	// pools lists the opened accounts of each tenant, in opening order.
	pools [tenants + 1][]core.AccountID
	// cross records the keys of payments whose tenant does not own the
	// payer or the payee.
	cross map[core.IdemKey]bool
	next  uint64 // accounts opened so far, numbering new accounts
}

// open asks a random bank to open a new account for a random tenant, and
// sometimes repeats the request or sends one with conflicting terms.
func (w *workload) open() {
	bank := core.BankNode(int(w.r.Below(uint64(w.banks))))
	acct := core.NewAccountID(bank, openedFirst+uint64(w.perBank)+w.t.next)
	w.t.next++
	v := variant{account: acct, tenant: core.TenantID(w.r.Range(1, tenants)), amount: core.Paise(w.r.Range(0, int64(openMax)))}
	w.openVariant(v)
	if w.r.Chance(repeatOpenPPM) {
		w.openVariant(v)
	}
	if w.r.Chance(conflictOpenPPM) {
		if w.r.Chance(Million / 2) {
			v.amount++
		} else {
			v.tenant = v.tenant%tenants + 1
		}
		w.openVariant(v)
	}
}

// openVariant sends a new OpenAccount request for v.
func (w *workload) openVariant(v variant) {
	idx := len(w.t.variants)
	for i := range w.t.variants {
		if w.t.variants[i] == v {
			idx = i
		}
	}
	if idx == len(w.t.variants) {
		w.t.variants = append(w.t.variants, v)
	}
	m := core.Message{
		ID: openIDBase + core.MsgID(len(w.t.opens)), Kind: core.MsgOpenAccount, From: core.NodeClient,
		To: v.account.Bank(), Payer: v.account, Amount: v.amount, Tenant: v.tenant,
	}
	w.t.opens = append(w.t.opens, openReq{msg: m, variant: idx})
	w.sendOpen(len(w.t.opens) - 1)
}

func (w *workload) sendOpen(i int) {
	r := &w.t.opens[i]
	r.sends++
	w.env.sendClient(&r.msg)
	w.env.scheduleItem(item{at: w.env.now().Add(clientRetryAfter), kind: itemClientRetry, aux: retryOpen, aux2: int64(i)})
}

// retryOpen marks a client retry item as one of an OpenAccount request.
const retryOpen = 1

// retryOpenReq re-sends OpenAccount request i if it is still unanswered.
func (w *workload) retryOpenReq(i int) {
	if i < 0 || i >= len(w.t.opens) {
		return
	}
	if r := &w.t.opens[i]; !r.replied && r.sends < clientMaxSends {
		w.sendOpen(i)
	}
}

// receiveOpen handles an OpenReply. A bank may open an account under one
// set of terms only: OPENED for two different variants of one account is an
// I10 violation.
func (w *workload) receiveOpen(m *core.Message) {
	i := int(m.ID - openIDBase)
	if m.ID < openIDBase || i >= len(w.t.opens) {
		return
	}
	r := &w.t.opens[i]
	r.replied = true
	if m.Result != core.ResultOpened {
		return
	}
	v := w.t.variants[r.variant]
	prev := w.t.opened[v.account]
	switch {
	case prev == 0:
		w.t.opened[v.account] = r.variant + 1
		w.t.pools[v.tenant] = append(w.t.pools[v.tenant], v.account)
	case prev != r.variant+1:
		first := w.t.variants[prev-1]
		w.env.clientViolation(m.From, v.amount, fmt.Sprintf(
			"Account %s/%d was opened for tenant %d with %s INR and again for tenant %d with %s INR",
			v.account.Bank(), v.account.Number(), first.tenant, first.amount, v.tenant, v.amount))
	}
}

// tenantPay pays between two opened accounts of one tenant.
func (w *workload) tenantPay() {
	t, ok := w.someTenant()
	if !ok {
		w.normal()
		return
	}
	pool := w.t.pools[t]
	payer, payee := pool[w.r.Below(uint64(len(pool)))], pool[w.r.Below(uint64(len(pool)))]
	w.pay(payer, payee, w.amount(normalAmountMax), t)
}

// crossTenant issues a payment whose tenant does not own the payer or the
// payee. The banks must refuse it, so it must never complete.
func (w *workload) crossTenant() {
	t, ok := w.someTenant()
	if !ok {
		w.normal()
		return
	}
	pool := w.t.pools[t]
	own := pool[w.r.Below(uint64(len(pool)))]
	other := w.account().ID // a genesis account, tenant 0
	amount := w.amount(normalAmountMax)
	const shapes = 3 // the three ways below to name the wrong tenant
	switch w.r.Below(shapes) {
	case 0:
		w.pay(own, other, amount, t) // payee belongs to tenant 0
	case 1:
		w.pay(other, own, amount, 0) // payee belongs to t
	default:
		w.pay(own, own, amount, t%tenants+1) // payer belongs to t
	}
	w.t.cross[w.lastKey] = true
}

// someTenant picks a random tenant that owns at least one opened account.
func (w *workload) someTenant() (core.TenantID, bool) {
	start := w.r.Range(1, tenants)
	for k := range int64(tenants) {
		t := core.TenantID((start+k-1)%tenants + 1)
		if len(w.t.pools[t]) > 0 {
			return t, true
		}
	}
	return 0, false
}

// auditTenants checks at the end of the run that no payment issued across
// tenants completed at the PSP (I10). With I7 and I9, which hold that a
// FAILED or REVERSED payment moved no money, this means no money moved.
func (w *workload) auditTenants(psp core.PSPView) {
	if psp == nil {
		return
	}
	psp.Requests(func(k core.IdemKey, _ core.Fingerprint, t core.TxnID, st core.PSPState) {
		if w.t.cross[k] && st == core.PSPCompleted {
			w.env.clientViolationTxn(t, crossTenantCompleted(t, k))
		}
	})
}

// checkTenantReply checks one reply for I10 as it arrives. A run whose
// nodes prune needs it: the PSP may forget a payment issued across tenants
// before the final audit reads its records.
func (w *workload) checkTenantReply(m *core.Message) {
	if w.t.cross[m.Key] && m.Status == core.StatusCompleted {
		w.env.clientViolationTxn(m.Txn, crossTenantCompleted(m.Txn, m.Key))
	}
}

// crossTenantCompleted is the I10 detail of a payment issued across
// tenants that completed.
func crossTenantCompleted(t core.TxnID, k core.IdemKey) string {
	return fmt.Sprintf("Txn %d (key %d) names a tenant that does not own its payer or payee, but it completed", t, k)
}
