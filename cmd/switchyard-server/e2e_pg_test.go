//go:build pg

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/shAsh-cy/switchyard/internal/api"
	"github.com/shAsh-cy/switchyard/internal/api/apitest"
)

const specPath = "../../api/openapi.yaml"

// e2eClient serves requests through the composed server's handler from one
// client address and checks every response against api/openapi.yaml. It
// reports contract violations with t.Errorf, so it may be used from other
// goroutines.
type e2eClient struct {
	t    *testing.T
	a    *app
	spec *apitest.Contract
	ip   string
}

func newE2EClient(t *testing.T, a *app, ip string) *e2eClient {
	t.Helper()
	spec, err := apitest.LoadContract(specPath)
	if err != nil {
		t.Fatal(err)
	}
	return &e2eClient{t: t, a: a, spec: spec, ip: ip}
}

func (c *e2eClient) do(method, path, body string, h map[string]string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.RemoteAddr = c.ip + ":40000"
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range h {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	c.a.handler.ServeHTTP(rec, req)
	if err := c.spec.Check(req, rec); err != nil {
		c.t.Errorf("%v\nbody: %s", err, rec.Body)
	}
	return rec
}

type e2eSandbox struct {
	APIKey   string `json:"api_key"`
	Accounts []struct {
		ID   string `json:"id"`
		Bank string `json:"bank"`
	} `json:"accounts"`
}

type e2ePayment struct {
	ID          string `json:"id"`
	Status      string `json:"status"`
	Transitions []struct {
		State string `json:"state"`
		Cause string `json:"cause"`
	} `json:"transitions"`
}

func (p e2ePayment) states() []string {
	var out []string
	for _, x := range p.Transitions {
		out = append(out, x.State)
	}
	return out
}

type e2eAccount struct {
	Available int64 `json:"available"`
	Held      int64 `json:"held"`
	Entries   []struct {
		Seq  int64  `json:"seq"`
		Step string `json:"step"`
	} `json:"entries"`
	NextCursor string `json:"next_cursor"`
}

func decodeAs[T any](t *testing.T, rec *httptest.ResponseRecorder, status int) T {
	t.Helper()
	var v T
	if rec.Code != status {
		t.Fatalf("status = %d, want %d; body %s", rec.Code, status, rec.Body)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &v); err != nil {
		t.Fatalf("decode %s: %v", rec.Body, err)
	}
	return v
}

func problemCode(t *testing.T, rec *httptest.ResponseRecorder, status int) string {
	t.Helper()
	return decodeAs[struct {
		Code string `json:"code"`
	}](t, rec, status).Code
}

func authz(key string) map[string]string { return map[string]string{"Authorization": "Bearer " + key} }

func withIdem(key, idem string) map[string]string {
	h := authz(key)
	h["Idempotency-Key"] = idem
	return h
}

func paymentBody(payer, payee string, amount int64, scenario string) string {
	b, _ := json.Marshal(map[string]any{"payer": payer, "payee": payee, "amount": amount, "scenario": scenario})
	return string(b)
}

func (c *e2eClient) sandbox() e2eSandbox {
	c.t.Helper()
	return decodeAs[e2eSandbox](c.t, c.do(http.MethodPost, "/v1/sandboxes", "", nil), http.StatusCreated)
}

func (c *e2eClient) account(key, id, query string) e2eAccount {
	c.t.Helper()
	return decodeAs[e2eAccount](c.t, c.do(http.MethodGet, "/v1/accounts/"+id+query, "", authz(key)), http.StatusOK)
}

// settled returns the payment once it is terminal, long-polling if the
// creation response was still pending.
func (c *e2eClient) settled(key string, p e2ePayment) e2ePayment {
	c.t.Helper()
	for range 3 {
		if p.Status != "PENDING" {
			return p
		}
		p = decodeAs[e2ePayment](c.t, c.do(http.MethodGet, "/v1/payments/"+p.ID+"?wait=10", "", authz(key)), http.StatusOK)
	}
	c.t.Fatalf("payment %s still pending: %+v", p.ID, p)
	return p
}

// finished returns the payment once the switch has reached a terminal
// state, which for a completed payment follows the response by the debit's
// commit (ADR 0024). It waits on the runtime's audit trail, which wakes on
// each change.
func (c *e2eClient) finished(key string, p e2ePayment) e2ePayment {
	c.t.Helper()
	txn, ok := api.ParsePayment(p.ID)
	if !ok {
		c.t.Fatalf("payment id %q", p.ID)
	}
	deadline := time.After(10 * time.Second)
	for {
		tr, changed := c.a.sandbox.Tracker.Watch(txn)
		if tr.Finished() {
			break
		}
		select {
		case <-changed:
		case <-deadline:
			c.t.Fatalf("payment %s never reached a terminal switch state: %+v", p.ID, tr)
		}
	}
	return decodeAs[e2ePayment](c.t, c.do(http.MethodGet, "/v1/payments/"+p.ID, "", authz(key)), http.StatusOK)
}

// scenarioPayments are one payment per scenario payee and one that
// exceeds the payer's funds, with the switch states each goes through and,
// where it matters, the result that caused one of them.
var scenarioPayments = []struct {
	scenario string
	amount   int64
	status   string
	states   []string
	// The transition into causeOf was caused by a message with this result.
	causeOf, cause string
}{
	{"none", 100_00, "COMPLETED", []string{"INITIATED", "DEBIT_RESERVED", "CREDIT_POSTED", "COMPLETED"},
		"CREDIT_POSTED", "CREDITED"},
	{"none", int64(api.DefaultOpening) * 2, "FAILED", []string{"INITIATED", "FAILED"}, "FAILED", "DECLINED"},
	{"beneficiary_declines", 100_00, "REVERSED",
		[]string{"INITIATED", "DEBIT_RESERVED", "REVERSAL_PENDING", "REVERSED"}, "REVERSAL_PENDING", "DECLINED"},
	{"credit_timeout", 100_00, "REVERSED",
		[]string{"INITIATED", "DEBIT_RESERVED", "CREDIT_UNCERTAIN", "REVERSAL_PENDING", "REVERSED"},
		"REVERSAL_PENDING", "CANCELLED"},
	{"credit_result_lost", 100_00, "COMPLETED",
		[]string{"INITIATED", "DEBIT_RESERVED", "CREDIT_UNCERTAIN", "CREDIT_POSTED", "COMPLETED"},
		"CREDIT_POSTED", "ALREADY_CREDITED"},
}

// causeOf returns the cause of the transition into state.
func (p e2ePayment) causeOf(state string) string {
	for _, x := range p.Transitions {
		if x.State == state {
			return x.Cause
		}
	}
	return ""
}

// TestSandboxFlowOnPostgreSQL drives the composed server (internal/core
// actors, pgstore, pgrepo, the system clock) through its HTTP handler: a
// sandbox, its accounts, one payment per scenario, idempotent replays,
// mismatches, and repeats in flight, tenant isolation, long polling, pagination, and rate limits.
// It then audits every bank's journal hash chain. Run it with
// scripts/with-postgres.sh and the pg build tag.
func TestSandboxFlowOnPostgreSQL(t *testing.T) {
	url := os.Getenv("SWITCHYARD_TEST_DATABASE_URL")
	if url == "" {
		t.Fatal("SWITCHYARD_TEST_DATABASE_URL is not set; run under scripts/with-postgres.sh")
	}
	cfg := config{DatabaseURL: url, Pepper: bytes.Repeat([]byte{3}, 32), LinkKey: bytes.Repeat([]byte{4}, 32)}
	withApp(t, cfg, func(a *app) {
		awaitReady(t, a)
		c := newE2EClient(t, a, "198.51.100.1")
		sb := c.sandbox()
		checkSeededAccounts(t, c, sb)
		first := checkScenarioPayments(t, c, sb)
		checkReplayAndMismatch(t, c, sb, first)
		checkKeyInFlight(t, c, sb)
		checkOtherTenant(t, c, sb, first)
		checkLongPoll(t, c, sb)
		checkPagination(t, c, sb)
		checkRateLimits(t, a, sb)
	})
	var out bytes.Buffer
	getenv := func(k string) string { return map[string]string{envDatabaseURL: url}[k] }
	if err := audit(context.Background(), getenv, &out); err != nil || strings.Count(out.String(), ": ok") != sandboxBanks {
		t.Fatalf("audit = %v, %q", err, out.String())
	}
}

func checkSeededAccounts(t *testing.T, c *e2eClient, sb e2eSandbox) {
	t.Helper()
	if len(sb.Accounts) != len(api.DefaultSeed()) {
		t.Fatalf("accounts = %d", len(sb.Accounts))
	}
	for _, acct := range sb.Accounts {
		got := c.account(sb.APIKey, acct.ID, "")
		if got.Available != int64(api.DefaultOpening) || got.Held != 0 || len(got.Entries) != 1 || got.Entries[0].Step != "opening" {
			t.Fatalf("account %s = %+v", acct.ID, got)
		}
	}
}

// checkScenarioPayments makes every payment of scenarioPayments, checks
// its outcome, history, and the balances, and returns the first payment's
// request and response for the replay checks.
func checkScenarioPayments(t *testing.T, c *e2eClient, sb e2eSandbox) e2eRequest {
	t.Helper()
	payer, payee := sb.Accounts[0].ID, sb.Accounts[5].ID
	var first e2eRequest
	for i, sc := range scenarioPayments {
		req := e2eRequest{idem: "scenario-" + strconv.Itoa(i), body: paymentBody(payer, payee, sc.amount, sc.scenario)}
		rec := c.do(http.MethodPost, "/v1/payments?wait=10", req.body, withIdem(sb.APIKey, req.idem))
		p := c.settled(sb.APIKey, decodeAs[e2ePayment](t, rec, http.StatusOK))
		if n := len(p.Transitions); p.Status != sc.status || n == 0 || !slices.Equal(p.states(), sc.states[:n]) {
			t.Fatalf("%s %d: answered %s, states %v; want %s, a prefix of %v", sc.scenario, sc.amount, p.Status,
				p.states(), sc.status, sc.states)
		}
		p = c.finished(sb.APIKey, p)
		if p.Status != sc.status || !slices.Equal(p.states(), sc.states) {
			t.Fatalf("%s %d: status %s, states %v; want %s, %v", sc.scenario, sc.amount, p.Status, p.states(), sc.status, sc.states)
		}
		if got := p.causeOf(sc.causeOf); !strings.Contains(got, " "+sc.cause+" ") {
			t.Fatalf("%s %d: %s caused by %q, want a %s result", sc.scenario, sc.amount, sc.causeOf, got, sc.cause)
		}
		if i == 0 {
			req.response = rec.Body.String()
			first = req
		}
	}
	// Two payments completed; the others were voided or never reserved.
	if got := c.account(sb.APIKey, payer, ""); got.Available != int64(api.DefaultOpening)-200_00 || got.Held != 0 {
		t.Fatalf("payer = %+v", got)
	}
	if got := c.account(sb.APIKey, payee, ""); got.Available != int64(api.DefaultOpening)+200_00 {
		t.Fatalf("payee = %+v", got)
	}
	return first
}

// e2eRequest is a payment request and the response it first received.
type e2eRequest struct {
	idem, body, response string
}

// checkReplayAndMismatch repeats the first payment request: it answers
// with the same payment, marked as replayed (ADR 0019); the same key with
// another body is refused.
func checkReplayAndMismatch(t *testing.T, c *e2eClient, sb e2eSandbox, first e2eRequest) {
	t.Helper()
	rec := c.do(http.MethodPost, "/v1/payments", first.body, withIdem(sb.APIKey, first.idem))
	var want e2ePayment
	if err := json.Unmarshal([]byte(first.response), &want); err != nil {
		t.Fatal(err)
	}
	got := decodeAs[e2ePayment](t, rec, http.StatusOK)
	if rec.Header().Get("Idempotent-Replayed") != "true" || got.ID != want.ID || got.Status != c.settled(sb.APIKey, want).Status {
		t.Fatalf("replay: %q %+v, first %+v", rec.Header().Get("Idempotent-Replayed"), got, want)
	}
	other := paymentBody(sb.Accounts[0].ID, sb.Accounts[5].ID, 1, "none")
	rec = c.do(http.MethodPost, "/v1/payments", other, withIdem(sb.APIKey, first.idem))
	if code := problemCode(t, rec, http.StatusUnprocessableEntity); code != "idempotency_key_mismatch" {
		t.Fatalf("mismatch code = %q", code)
	}
}

// pollInterval spaces the reads that wait for a reservation, well below
// the per-key rate limit.
const pollInterval = 200 * time.Millisecond

// checkKeyInFlight repeats a request while the first one with the same key
// is still waiting for its outcome: the repeat waits on the same payment
// and answers with it, and so does a repeat after the first has answered.
func checkKeyInFlight(t *testing.T, c *e2eClient, sb e2eSandbox) {
	t.Helper()
	payer := sb.Accounts[1].ID
	body := paymentBody(payer, sb.Accounts[4].ID, 50_00, "credit_timeout")
	h := withIdem(sb.APIKey, "in-flight")
	done := make(chan *httptest.ResponseRecorder, 1)
	go func() { done <- c.do(http.MethodPost, "/v1/payments?wait=10", body, h) }()
	// The reservation is visible once the first request has taken the key
	// and the payment is in flight; credit_timeout keeps it there for the
	// credit deadline.
	deadline := time.Now().Add(readyTimeout)
	for c.account(sb.APIKey, payer, "").Held == 0 {
		if time.Now().After(deadline) {
			t.Fatal("payment never reserved")
		}
		time.Sleep(pollInterval)
	}
	rec := c.do(http.MethodPost, "/v1/payments?wait=10", body, h)
	repeat := c.settled(sb.APIKey, decodeAs[e2ePayment](t, rec, http.StatusOK))
	if rec.Header().Get("Idempotent-Replayed") != "true" {
		t.Fatalf("repeat in flight not marked as replayed: %+v", repeat)
	}
	firstRec := <-done
	p := c.settled(sb.APIKey, decodeAs[e2ePayment](t, firstRec, http.StatusOK))
	if p.Status != "REVERSED" || repeat.ID != p.ID || repeat.Status != p.Status {
		t.Fatalf("in-flight payment = %+v, repeat %+v", p, repeat)
	}
	rec = c.do(http.MethodPost, "/v1/payments?wait=10", body, h)
	again := decodeAs[e2ePayment](t, rec, http.StatusOK)
	if rec.Header().Get("Idempotent-Replayed") != "true" || again.ID != p.ID || again.Status != p.Status {
		t.Fatalf("replay after completion: %q %+v", rec.Header().Get("Idempotent-Replayed"), again)
	}
	if got := c.account(sb.APIKey, payer, ""); got.Held != 0 || got.Available != int64(api.DefaultOpening) {
		t.Fatalf("payer after the reversed payment and its repeats = %+v", got)
	}
}

func checkOtherTenant(t *testing.T, c *e2eClient, sb e2eSandbox, first e2eRequest) {
	t.Helper()
	other := c.sandbox()
	var p e2ePayment
	if err := json.Unmarshal([]byte(first.response), &p); err != nil {
		t.Fatal(err)
	}
	rec := c.do(http.MethodGet, "/v1/payments/"+p.ID, "", authz(other.APIKey))
	if code := problemCode(t, rec, http.StatusNotFound); code != "not_found" {
		t.Fatalf("payment of another sandbox: %q", code)
	}
	rec = c.do(http.MethodGet, "/v1/accounts/"+sb.Accounts[0].ID, "", authz(other.APIKey))
	if code := problemCode(t, rec, http.StatusNotFound); code != "not_found" {
		t.Fatalf("account of another sandbox: %q", code)
	}
	body := paymentBody(sb.Accounts[0].ID, other.Accounts[0].ID, 1, "none")
	rec = c.do(http.MethodPost, "/v1/payments", body, withIdem(other.APIKey, "steal"))
	if code := problemCode(t, rec, http.StatusForbidden); code != "forbidden" {
		t.Fatalf("payment from another sandbox's account: %q", code)
	}
	if got := c.account(sb.APIKey, sb.Accounts[0].ID, ""); got.Available != int64(api.DefaultOpening)-200_00 {
		t.Fatalf("payer changed by another sandbox: %+v", got)
	}
}

// checkLongPoll creates a payment without waiting, so it answers while the
// payment is pending, then waits for the outcome with GET ?wait.
func checkLongPoll(t *testing.T, c *e2eClient, sb e2eSandbox) {
	t.Helper()
	body := paymentBody(sb.Accounts[2].ID, sb.Accounts[3].ID, 10_00, "credit_timeout")
	p := decodeAs[e2ePayment](t, c.do(http.MethodPost, "/v1/payments?wait=0", body, withIdem(sb.APIKey, "long-poll")), http.StatusOK)
	if p.Status != "PENDING" {
		t.Fatalf("credit_timeout payment answered %s without waiting", p.Status)
	}
	start := time.Now()
	rec := c.do(http.MethodGet, "/v1/payments/"+p.ID+"?wait=10", "", authz(sb.APIKey))
	got := decodeAs[e2ePayment](t, rec, http.StatusOK)
	if got.Status != "REVERSED" {
		t.Fatalf("after long poll: %+v (waited %s)", got, time.Since(start))
	}
	if waited := time.Since(start); waited >= 10*time.Second {
		t.Fatalf("long poll ran to its limit (%s) instead of waking on the outcome", waited)
	}
}

// checkPagination pages through the payer's entries two at a time and
// compares them with one large page.
func checkPagination(t *testing.T, c *e2eClient, sb e2eSandbox) {
	t.Helper()
	id := sb.Accounts[0].ID
	all := c.account(sb.APIKey, id, "?limit=100")
	var seqs []int64
	cursor := ""
	for {
		q := "?limit=2"
		if cursor != "" {
			q += "&cursor=" + cursor
		}
		page := c.account(sb.APIKey, id, q)
		if len(page.Entries) > 2 {
			t.Fatalf("page of %d entries", len(page.Entries))
		}
		for _, e := range page.Entries {
			seqs = append(seqs, e.Seq)
		}
		if page.NextCursor == "" {
			break
		}
		cursor = page.NextCursor
	}
	if len(seqs) != len(all.Entries) || len(seqs) < 2 || all.NextCursor != "" {
		t.Fatalf("paged %d entries, one page %d (next %q)", len(seqs), len(all.Entries), all.NextCursor)
	}
	for i, s := range seqs {
		if s != all.Entries[i].Seq || s != int64(len(seqs)-i) {
			t.Fatalf("seqs = %v", seqs)
		}
	}
}

// checkRateLimits exhausts the per-key bucket from one fresh address and
// the per-address bucket from another, with the server's default rates.
func checkRateLimits(t *testing.T, a *app, sb e2eSandbox) {
	t.Helper()
	path := "/v1/accounts/" + sb.Accounts[0].ID
	limited := func(c *e2eClient, h map[string]string, budget int) *httptest.ResponseRecorder {
		for range budget {
			if rec := c.do(http.MethodGet, path, "", h); rec.Code == http.StatusTooManyRequests {
				return rec
			}
		}
		t.Fatalf("no 429 within %d requests from %s", budget, c.ip)
		return nil
	}
	// The key's burst is smaller than the address's, so the key runs out first.
	rec := limited(newE2EClient(t, a, "198.51.100.2"), authz(sb.APIKey), api.DefaultIPRate.Burst)
	if code := problemCode(t, rec, http.StatusTooManyRequests); code != "rate_limited" || rec.Header().Get("Retry-After") == "" {
		t.Fatalf("key limit: %q, Retry-After %q", code, rec.Header().Get("Retry-After"))
	}
	rec = limited(newE2EClient(t, a, "198.51.100.3"), nil, 2*api.DefaultIPRate.Burst)
	if code := problemCode(t, rec, http.StatusTooManyRequests); code != "rate_limited" || rec.Header().Get("Retry-After") == "" {
		t.Fatalf("address limit: %q, Retry-After %q", code, rec.Header().Get("Retry-After"))
	}
}
