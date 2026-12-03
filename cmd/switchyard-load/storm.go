package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand/v2"
	"net/http"
	"sync"
	"time"
)

// keyPolicy is how a storm client chooses idempotency keys.
type keyPolicy uint8

// Key policies.
const (
	// freshKeys sends every request, retries and duplicates included, with
	// a new key, as a client without idempotency keys would: each one is
	// a new payment.
	freshKeys keyPolicy = iota + 1
	// reuseKeys sends every request for one payment with the same key.
	reuseKeys
)

func (p keyPolicy) String() string {
	if p == reuseKeys {
		return "one key per payment"
	}
	return "a new key per request"
}

// Retry storm parameters. Short attempts time out at a uniform duration in
// [stormTimeoutMin, stormTimeoutMax], often before the payment completes;
// one request in stormDupOneIn is sent twice at once. After the short
// attempts the client retries with requestTimeout until it gets an outcome.
const (
	stormTimeoutMin  = 2 * time.Millisecond
	stormTimeoutMax  = 60 * time.Millisecond
	stormDupOneIn    = 4
	stormSettleTries = 20
	stormSettlePause = 200 * time.Millisecond
	// maxRetryAfter caps a wait the server asks for. The API's longest is
	// its write timeout, about 21 s.
	maxRetryAfter = 30 * time.Second
	// stormAmountBase is the amount of a client's first payment, in paise.
	// Payment i of a client is stormAmountBase+i, so the payer's ledger
	// tells which payment each debit belongs to.
	stormAmountBase = 1000
	settlePoll      = time.Second
	settleTimeout   = 60 * time.Second
	entriesPage     = 100
)

type stormConfig struct {
	clients, payments, attempts int
	seed                        uint64
}

// stormTally counts what the clients sent and received.
type stormTally struct {
	sent, duplicateSends, timeouts, conflicts, limited, otherErrors, gaveUp int
}

func (t *stormTally) add(o stormTally) {
	t.sent += o.sent
	t.duplicateSends += o.duplicateSends
	t.timeouts += o.timeouts
	t.conflicts += o.conflicts
	t.limited += o.limited
	t.otherErrors += o.otherErrors
	t.gaveUp += o.gaveUp
}

// stormResult is one retry storm.
type stormResult struct {
	stormTally
	policy  keyPolicy
	logical int
	// debited is the number of payments committed against the payers;
	// duplicateDebits of them repeat a payment already debited, and missing
	// counts payments never debited.
	debited, duplicateDebits, missing int
}

// runStorm runs cfg.clients clients in parallel, each with its own sandbox,
// each making cfg.payments payments with aggressive retries, then counts
// the debits on every payer's ledger once the server has settled.
func runStorm(ctx context.Context, base string, cfg stormConfig, policy keyPolicy) (stormResult, error) {
	block := blockStormFresh
	if policy == reuseKeys {
		block = blockStormReuse
	}
	ids, err := newIdentities(ctx, base, block, cfg.clients)
	if err != nil {
		return stormResult{}, err
	}
	tallies := make([]stormTally, len(ids))
	var wg sync.WaitGroup
	for i, id := range ids {
		c := &stormClient{id: id, cfg: cfg, policy: policy, rng: rand.New(rand.NewPCG(cfg.seed, uint64(i)))} //nolint:gosec // reproducible timing choices, not a secret
		wg.Go(func() { tallies[i] = c.run(ctx) })
	}
	wg.Wait()
	if err := awaitSettled(ctx, ids); err != nil {
		return stormResult{}, err
	}
	r := stormResult{policy: policy, logical: cfg.clients * cfg.payments}
	for i, id := range ids {
		r.add(tallies[i])
		debits, err := committedDebits(ctx, id, id.accounts[0])
		if err != nil {
			return r, err
		}
		r.count(debits, cfg.payments)
	}
	return r, nil
}

// count adds the debits of one payer that made n payments.
func (r *stormResult) count(debits map[int64]int, n int) {
	for i := range n {
		d := debits[stormAmountBase+int64(i)]
		r.debited += d
		if d == 0 {
			r.missing++
		}
		if d > 1 {
			r.duplicateDebits += d - 1
		}
	}
}

// stormClient makes payments from one sandbox.
type stormClient struct {
	id     *identity
	cfg    stormConfig
	policy keyPolicy
	rng    *rand.Rand
	t      stormTally
}

func (c *stormClient) run(ctx context.Context) stormTally {
	payer, payee := c.id.accounts[0], c.id.accounts[accountsApart]
	for i := range c.cfg.payments {
		c.payment(ctx, i, paymentBody(payer, payee, stormAmountBase+int64(i)))
	}
	return c.t
}

// payment retries payment i until a request returns its outcome. The
// short attempts ignore Retry-After; the later ones honour it.
func (c *stormClient) payment(ctx context.Context, i int, body []byte) {
	var after time.Duration
	for k := range c.cfg.attempts + stormSettleTries {
		timeout := requestTimeout
		if k < c.cfg.attempts {
			timeout = stormTimeoutMin + time.Duration(c.rng.Int64N(int64(stormTimeoutMax-stormTimeoutMin)))
		} else {
			time.Sleep(min(max(after, stormSettlePause), maxRetryAfter))
		}
		done, retryAfter := c.attempt(ctx, fmt.Sprintf("storm-%d-%d", i, k), body, timeout)
		if done || ctx.Err() != nil {
			return
		}
		after = retryAfter
	}
	c.t.gaveUp++
}

// attempt sends one request, sometimes twice at once, and reports whether
// a copy returned the payment's outcome, and the longest Retry-After it
// was given. key names this attempt; under reuseKeys the payment's key is
// used instead.
func (c *stormClient) attempt(ctx context.Context, key string, body []byte, timeout time.Duration) (bool, time.Duration) {
	copies := 1
	if c.rng.IntN(stormDupOneIn) == 0 {
		copies = 2
	}
	c.pace(copies)
	outcomes := make([]sent, copies)
	var wg sync.WaitGroup
	for j := range copies {
		k := c.requestKey(key, j)
		wg.Go(func() { outcomes[j] = c.send(ctx, k, body, timeout) })
	}
	wg.Wait()
	c.t.sent += copies
	c.t.duplicateSends += copies - 1
	done, after := false, time.Duration(0)
	for _, o := range outcomes {
		c.t.record(o.outcome)
		done = done || o.outcome == sendDone
		after = max(after, o.retryAfter)
	}
	return done, after
}

// requestKey is the idempotency key of copy j of an attempt.
func (c *stormClient) requestKey(attemptKey string, j int) string {
	if c.policy == reuseKeys {
		return paymentKey(attemptKey)
	}
	return fmt.Sprintf("%s-%d", attemptKey, j)
}

// paymentKey strips the attempt number from "storm-<i>-<k>".
func paymentKey(attemptKey string) string {
	for n := len(attemptKey) - 1; n >= 0; n-- {
		if attemptKey[n] == '-' {
			return attemptKey[:n]
		}
	}
	return attemptKey
}

// pace keeps the client below the server's rate limits.
func (c *stormClient) pace(requests int) {
	if d := time.Until(c.id.next); d > 0 {
		time.Sleep(d)
	}
	c.id.next = time.Now().Add(time.Duration(requests) * identityInterval)
}

// sent is the outcome of one request and the Retry-After it carried.
type sent struct {
	outcome    sendOutcome
	retryAfter time.Duration
}

// sendOutcome classifies one request.
type sendOutcome uint8

const (
	sendDone sendOutcome = iota + 1
	sendTimeout
	sendConflict
	sendLimited
	sendOther
)

func (t *stormTally) record(o sendOutcome) {
	switch o {
	case sendTimeout:
		t.timeouts++
	case sendConflict:
		t.conflicts++
	case sendLimited:
		t.limited++
	case sendOther:
		t.otherErrors++
	case sendDone:
	}
}

// send makes one request. A 200 with a pending payment is followed up with
// GET ?wait until the payment is terminal.
func (c *stormClient) send(ctx context.Context, key string, body []byte, timeout time.Duration) sent {
	r, err := c.id.send(ctx, http.MethodPost, "/v1/payments?wait=10", body,
		map[string]string{"Idempotency-Key": key}, timeout)
	switch {
	case errors.Is(err, context.DeadlineExceeded):
		return sent{outcome: sendTimeout}
	case err != nil:
		return sent{outcome: sendOther}
	case r.status == http.StatusConflict:
		return sent{outcome: sendConflict, retryAfter: r.retryAfter}
	case r.status == http.StatusTooManyRequests:
		return sent{outcome: sendLimited, retryAfter: r.retryAfter}
	case r.status != http.StatusOK:
		return sent{outcome: sendOther, retryAfter: r.retryAfter}
	}
	return sent{outcome: c.follow(ctx, r.body)}
}

// follow waits for the payment in a 200 response to become terminal.
func (c *stormClient) follow(ctx context.Context, body []byte) sendOutcome {
	var p payment
	if json.Unmarshal(body, &p) != nil {
		return sendOther
	}
	for range stormSettleTries {
		if p.terminal() {
			return sendDone
		}
		status, resp, err := c.id.do(ctx, http.MethodGet, "/v1/payments/"+p.ID+"?wait=10", nil, nil, requestTimeout)
		if err != nil || status != http.StatusOK || json.Unmarshal(resp, &p) != nil {
			return sendOther
		}
	}
	return sendOther
}

// accountPage is the part of GET /v1/accounts/{id} the storm reads.
type accountPage struct {
	Held    int64 `json:"held"`
	Entries []struct {
		Seq       int64  `json:"seq"`
		PaymentID string `json:"payment_id"`
		Step      string `json:"step"`
		Amount    int64  `json:"amount"`
	} `json:"entries"`
	NextCursor string `json:"next_cursor"`
}

func (id *identity) accountPage(ctx context.Context, acct, cursor string) (accountPage, error) {
	path := fmt.Sprintf("/v1/accounts/%s?limit=%d", acct, entriesPage)
	if cursor != "" {
		path += "&cursor=" + cursor
	}
	if d := time.Until(id.next); d > 0 {
		time.Sleep(d)
	}
	id.next = time.Now().Add(identityInterval)
	var p accountPage
	status, body, err := id.do(ctx, http.MethodGet, path, nil, nil, requestTimeout)
	if err != nil {
		return p, err
	}
	if status != http.StatusOK {
		return p, fmt.Errorf("GET %s: HTTP %d %s", path, status, body)
	}
	return p, json.Unmarshal(body, &p)
}

// awaitSettled waits until no payer holds funds and no payer's ledger has
// changed for one poll interval, so every payment still in flight inside
// the server has finished.
func awaitSettled(ctx context.Context, ids []*identity) error {
	ctx, cancel := context.WithTimeout(ctx, settleTimeout)
	defer cancel()
	last := make([]int64, len(ids))
	for stable := false; !stable; {
		stable = true
		for i, id := range ids {
			p, err := id.accountPage(ctx, id.accounts[0], "")
			if err != nil {
				return fmt.Errorf("settle: %w", err)
			}
			top := int64(0)
			if len(p.Entries) > 0 {
				top = p.Entries[0].Seq
			}
			if p.Held != 0 || top != last[i] {
				stable = false
			}
			last[i] = top
		}
		if !stable {
			time.Sleep(settlePoll)
		}
	}
	return nil
}

// committedDebits returns, by amount, how many payments the payer's ledger
// shows reserved and not voided, which after settling means committed.
func committedDebits(ctx context.Context, id *identity, payer string) (map[int64]int, error) {
	reserved := map[string]int64{}
	voided := map[string]bool{}
	for cursor, first := "", true; first || cursor != ""; first = false {
		p, err := id.accountPage(ctx, payer, cursor)
		if err != nil {
			return nil, err
		}
		for _, e := range p.Entries {
			switch e.Step {
			case "reserve":
				reserved[e.PaymentID] = -e.Amount
			case "void":
				voided[e.PaymentID] = true
			}
		}
		cursor = p.NextCursor
	}
	out := map[int64]int{}
	for pid, amount := range reserved {
		if !voided[pid] {
			out[amount]++
		}
	}
	return out, nil
}
