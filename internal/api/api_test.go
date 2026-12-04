package api_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/shAsh-cy/switchyard/internal/api"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/runtime"
)

var errOverloaded = runtime.ErrOverloaded

// TestFailedSandboxCreationIsRecorded checks that the sandbox is recorded
// before its banks open accounts, so a creation that fails after that
// still counts against the address's cap (and expires with its accounts)
// instead of leaving untracked accounts behind.
func TestFailedSandboxCreationIsRecorded(t *testing.T) {
	e := newEnv(t, api.Config{SandboxesPerOrigin: 1})
	e.d.Drive(t, e.d.Ready)
	e.protocol.overloaded = true
	expect(t, e.do(request{method: http.MethodPost, path: "/v1/sandboxes"}), http.StatusTooManyRequests, "overloaded")
	e.protocol.overloaded = false
	expect(t, e.do(request{method: http.MethodPost, path: "/v1/sandboxes"}), http.StatusTooManyRequests, "sandbox_limit")
}

// TestSandboxCreationOutlivesItsClient serves a creation whose client has
// already gone: the openings must not be cut short by the client's
// context.
func TestSandboxCreationOutlivesItsClient(t *testing.T) {
	e := newEnv(t, api.Config{})
	e.d.Drive(t, e.d.Ready)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	req := httptest.NewRequestWithContext(ctx, http.MethodPost, baseURL+"/v1/sandboxes", nil)
	req.RemoteAddr = e.ip + ":40000"
	rec := httptest.NewRecorder()
	e.handler.ServeHTTP(rec, req)
	expect(t, rec, http.StatusCreated, "")
}

var keyPattern = regexp.MustCompile(`^sk_sbx_[0-9a-f]{16}_[0-9a-f]{64}$`)

func TestCreateSandboxSeedsAccounts(t *testing.T) {
	checkCreateSandboxSeedsAccounts(t, newEnv(t, api.Config{}))
}

func checkCreateSandboxSeedsAccounts(t *testing.T, e *env) {
	sb := e.sandbox()
	if !keyPattern.MatchString(sb.APIKey) {
		t.Fatalf("api key %q has the wrong format", sb.APIKey)
	}
	if len(sb.Accounts) != 6 {
		t.Fatalf("accounts = %d, want 6", len(sb.Accounts))
	}
	banks := map[string]int{}
	for _, a := range sb.Accounts {
		banks[a.Bank]++
		got := e.account(sb.APIKey, a.ID, "")
		if got.Available != int64(api.DefaultOpening) || len(got.Entries) != 1 || got.Entries[0].Step != "opening" {
			t.Fatalf("account %s = %+v", a.ID, got)
		}
	}
	if banks["bank1"] != 2 || banks["bank2"] != 2 || banks["bank3"] != 2 {
		t.Fatalf("accounts per bank = %v", banks)
	}
}

func TestPaymentOutcomes(t *testing.T) { checkPaymentOutcomes(t, newEnv(t, api.Config{})) }

func checkPaymentOutcomes(t *testing.T, e *env) {
	sb := e.sandbox()
	payer, payee := sb.Accounts[0].ID, sb.Accounts[2].ID
	cases := []struct {
		scenario string
		amount   int64
		want     string
	}{
		{"none", 100_00, "COMPLETED"},
		{"none", int64(api.DefaultOpening) * 2, "FAILED"},
		{"beneficiary_declines", 100_00, "REVERSED"},
	}
	for i, c := range cases {
		rec := e.pay(sb.APIKey, "k"+string(rune('a'+i)), payBody(payer, payee, c.amount, c.scenario))
		expect(t, rec, http.StatusOK, "")
		p := decode[payment](t, rec)
		if p.Status != c.want || p.Scenario != c.scenario || len(p.Transitions) == 0 {
			t.Fatalf("%s: payment = %+v", c.scenario, p)
		}
		if p.Transitions[0].State != "INITIATED" || p.Transitions[len(p.Transitions)-1].State != c.want {
			t.Fatalf("%s: transitions = %+v", c.scenario, p.Transitions)
		}
		// The response is built once the switch is terminal but leaves only
		// once the PSP holds the same status.
		txn, _ := api.ParsePayment(p.ID)
		if tr, _ := e.d.Tracker.Watch(txn); tr.Status().String() != c.want {
			t.Fatalf("%s: PSP status at response = %s", c.scenario, tr.Status())
		}
	}
	a := e.account(sb.APIKey, payer, "")
	if a.Available != int64(api.DefaultOpening)-100_00 || a.Held != 0 {
		t.Fatalf("payer = %+v", a)
	}
	// opening, reserve, commit (completed); reserve, void (reversed).
	steps := []string{}
	for _, x := range a.Entries {
		steps = append(steps, x.Step)
	}
	if strings.Join(steps, ",") != "void,reserve,commit,reserve,opening" {
		t.Fatalf("payer entries newest first = %v", steps)
	}
	if b := e.account(sb.APIKey, payee, ""); b.Available != int64(api.DefaultOpening)+100_00 {
		t.Fatalf("payee = %+v", b)
	}
}

func TestGetPayment(t *testing.T) { checkGetPayment(t, newEnv(t, api.Config{})) }

func checkGetPayment(t *testing.T, e *env) {
	sb := e.sandbox()
	p := decode[payment](t, e.pay(sb.APIKey, "g1", payBody(sb.Accounts[0].ID, sb.Accounts[1].ID, 5, "none")))
	rec := e.do(request{method: http.MethodGet, path: "/v1/payments/" + p.ID + "?wait=5s", header: bearer(sb.APIKey)})
	expect(t, rec, http.StatusOK, "")
	if got := decode[payment](t, rec); got.Status != "COMPLETED" || got.ID != p.ID {
		t.Fatalf("payment = %+v", got)
	}
	other := e.sandbox()
	rec = e.do(request{method: http.MethodGet, path: "/v1/payments/" + p.ID, header: bearer(other.APIKey)})
	expect(t, rec, http.StatusNotFound, "not_found")
	rec = e.do(request{method: http.MethodGet, path: "/v1/payments/txn_XYZ", header: bearer(sb.APIKey)})
	expect(t, rec, http.StatusBadRequest, "validation_failed")
	rec = e.do(request{method: http.MethodGet, path: "/v1/payments/" + p.ID + "?wait=11", header: bearer(sb.APIKey)})
	expect(t, rec, http.StatusBadRequest, "validation_failed")
}

func TestIdempotency(t *testing.T) { checkIdempotency(t, newEnv(t, api.Config{})) }

func checkIdempotency(t *testing.T, e *env) {
	sb := e.sandbox()
	body := payBody(sb.Accounts[0].ID, sb.Accounts[3].ID, 250, "none")
	first := e.pay(sb.APIKey, "same-key", body)
	expect(t, first, http.StatusOK, "")
	again := e.pay(sb.APIKey, "same-key", body)
	expect(t, again, http.StatusOK, "")
	if again.Header().Get("Idempotent-Replayed") != "true" || again.Body.String() != first.Body.String() {
		t.Fatalf("replay differs: %s vs %s", again.Body, first.Body)
	}
	if first.Header().Get("Idempotent-Replayed") != "" {
		t.Fatal("first response marked as replayed")
	}
	// Whitespace and the default scenario do not change the fingerprint.
	equivalent := `{ "amount": 250, "payee": "` + sb.Accounts[3].ID + `", "payer": "` + sb.Accounts[0].ID + `" }`
	expect(t, e.pay(sb.APIKey, "same-key", equivalent), http.StatusOK, "")
	other := payBody(sb.Accounts[0].ID, sb.Accounts[3].ID, 251, "none")
	expect(t, e.pay(sb.APIKey, "same-key", other), http.StatusUnprocessableEntity, "idempotency_key_mismatch")
	// The key is scoped to the API key: another sandbox may reuse it.
	sb2 := e.sandbox()
	expect(t, e.pay(sb2.APIKey, "same-key", payBody(sb2.Accounts[0].ID, sb2.Accounts[3].ID, 1, "none")), http.StatusOK, "")
	a := e.account(sb.APIKey, sb.Accounts[0].ID, "")
	if a.Available != int64(api.DefaultOpening)-250 {
		t.Fatalf("payment applied more than once: %+v", a)
	}
}

func TestIdempotencyKeyInFlight(t *testing.T) {
	checkIdempotencyKeyInFlight(t, newEnv(t, api.Config{}))
}

func checkIdempotencyKeyInFlight(t *testing.T, e *env) {
	sb := e.sandbox()
	keyID := strings.Split(strings.TrimPrefix(sb.APIKey, "sk_sbx_"), "_")[0]
	body := payBody(sb.Accounts[0].ID, sb.Accounts[3].ID, 250, "none")
	// Hold the key as an in-flight request would, with the fingerprint of
	// the same body: take it once, then make the repo forget the response.
	expect(t, e.pay(sb.APIKey, "busy", body), http.StatusOK, "")
	rec, _, err := e.repo.Begin(t.Context(), api.IdemRecord{KeyID: keyID, Key: "busy"}, e.clock.Now())
	if err != nil {
		t.Fatal(err)
	}
	if err := e.repo.Release(t.Context(), keyID, "busy"); err != nil {
		t.Fatal(err)
	}
	rec.Response, rec.LockedUntil = nil, e.clock.Now().Add(30*time.Second)
	if _, _, err := e.repo.Begin(t.Context(), rec, e.clock.Now()); err != nil {
		t.Fatal(err)
	}
	got := e.pay(sb.APIKey, "busy", body)
	expect(t, got, http.StatusConflict, "idempotency_key_in_use")
	if got.Header().Get("Retry-After") != "30" {
		t.Fatalf("Retry-After = %q", got.Header().Get("Retry-After"))
	}
	// Once the lock expires, a retry takes over and the PSP deduplicates.
	e.clock.advance(31 * time.Second)
	expect(t, e.pay(sb.APIKey, "busy", body), http.StatusOK, "")
	if a := e.account(sb.APIKey, sb.Accounts[0].ID, ""); a.Available != int64(api.DefaultOpening)-250 {
		t.Fatalf("payment applied twice: %+v", a)
	}
}

func TestAuthentication(t *testing.T) {
	e := newEnv(t, api.Config{})
	sb := e.sandbox()
	path := "/v1/accounts/" + sb.Accounts[0].ID
	forged := sb.APIKey[:len(sb.APIKey)-1] + "0"
	if forged == sb.APIKey {
		forged = sb.APIKey[:len(sb.APIKey)-1] + "1"
	}
	for name, h := range map[string]map[string]string{
		"missing":   nil,
		"malformed": bearer("sk_sbx_nope"),
		"forged":    bearer(forged),
		"basic":     {"Authorization": "Basic " + sb.APIKey},
	} {
		rec := e.do(request{method: http.MethodGet, path: path, header: h})
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("%s: status %d", name, rec.Code)
		}
	}
	e.clock.advance(api.DefaultSandboxTTL)
	expect(t, e.do(request{method: http.MethodGet, path: path, header: bearer(sb.APIKey)}), http.StatusUnauthorized, "unauthorized")
}

func TestAccountsOfAnotherSandboxAreForbidden(t *testing.T) {
	checkAccountsOfAnotherSandboxAreForbidden(t, newEnv(t, api.Config{}))
}

func checkAccountsOfAnotherSandboxAreForbidden(t *testing.T, e *env) {
	a, b := e.sandbox(), e.sandbox()
	rec := e.pay(a.APIKey, "x1", payBody(a.Accounts[0].ID, b.Accounts[0].ID, 1, "none"))
	expect(t, rec, http.StatusForbidden, "forbidden")
	rec = e.do(request{method: http.MethodGet, path: "/v1/accounts/" + b.Accounts[0].ID, header: bearer(a.APIKey)})
	expect(t, rec, http.StatusNotFound, "not_found")
}

func TestPaymentValidation(t *testing.T) {
	e := newEnv(t, api.Config{})
	sb := e.sandbox()
	p, q := sb.Accounts[0].ID, sb.Accounts[1].ID
	cases := map[string]struct {
		body   string
		status int
		code   string
	}{
		"unknown field":  {`{"payer":"` + p + `","payee":"` + q + `","amount":1,"extra":1}`, 400, "bad_request"},
		"not json":       {`payer=1`, 400, "bad_request"},
		"two objects":    {payBody(p, q, 1, "none") + payBody(p, q, 1, "none"), 400, "bad_request"},
		"fractional":     {`{"payer":"` + p + `","payee":"` + q + `","amount":1.5}`, 400, "bad_request"},
		"missing amount": {`{"payer":"` + p + `","payee":"` + q + `"}`, 422, "validation_failed"},
		"zero amount":    {payBody(p, q, 0, "none"), 422, "validation_failed"},
		"too large":      {payBody(p, q, 10_000_000_001, "none"), 422, "validation_failed"},
		"same account":   {payBody(p, p, 1, "none"), 422, "validation_failed"},
		"bad account":    {payBody("acc_1", q, 1, "none"), 422, "validation_failed"},
		"bad scenario":   {payBody(p, q, 1, "explode"), 422, "validation_failed"},
		"huge body":      {`{"payer":"` + strings.Repeat("a", 5000) + `"}`, 413, "payload_too_large"},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			expect(t, e.pay(sb.APIKey, "v-"+strings.ReplaceAll(name, " ", "-"), c.body), c.status, c.code)
		})
	}
	h := bearer(sb.APIKey)
	rec := e.do(request{method: http.MethodPost, path: "/v1/payments", body: payBody(p, q, 1, "none"), header: h})
	expect(t, rec, http.StatusBadRequest, "bad_request")
	h["Idempotency-Key"] = "has space"
	rec = e.do(request{method: http.MethodPost, path: "/v1/payments", body: payBody(p, q, 1, "none"), header: h})
	expect(t, rec, http.StatusBadRequest, "bad_request")
}

func TestAccountPagination(t *testing.T) { checkAccountPagination(t, newEnv(t, api.Config{})) }

func checkAccountPagination(t *testing.T, e *env) {
	sb := e.sandbox()
	for i := range 3 {
		expect(t, e.pay(sb.APIKey, "p"+string(rune('0'+i)), payBody(sb.Accounts[0].ID, sb.Accounts[1].ID, 10, "none")), http.StatusOK, "")
	}
	// 1 opening + 3 * (reserve, commit) = 7 entries.
	var seqs []int64
	cursor := ""
	for {
		q := "?limit=3"
		if cursor != "" {
			q += "&cursor=" + cursor
		}
		page := e.account(sb.APIKey, sb.Accounts[0].ID, q)
		for _, x := range page.Entries {
			seqs = append(seqs, x.Seq)
		}
		if page.NextCursor == "" {
			break
		}
		cursor = page.NextCursor
	}
	if len(seqs) != 7 || seqs[0] != 7 || seqs[6] != 1 {
		t.Fatalf("seqs = %v", seqs)
	}
	rec := e.do(request{method: http.MethodGet, path: "/v1/accounts/" + sb.Accounts[0].ID + "?limit=0", header: bearer(sb.APIKey)})
	expect(t, rec, http.StatusBadRequest, "validation_failed")
	rec = e.do(request{method: http.MethodGet, path: "/v1/accounts/" + sb.Accounts[0].ID + "?cursor=zz", header: bearer(sb.APIKey)})
	expect(t, rec, http.StatusBadRequest, "validation_failed")
}

func TestLimits(t *testing.T) {
	e := newEnv(t, api.Config{SandboxesPerOrigin: 2, PaymentsPerSandbox: 1})
	sb := e.sandbox()
	e.sandbox()
	expect(t, e.do(request{method: http.MethodPost, path: "/v1/sandboxes"}), http.StatusTooManyRequests, "sandbox_limit")
	body := payBody(sb.Accounts[0].ID, sb.Accounts[1].ID, 1, "none")
	expect(t, e.pay(sb.APIKey, "l1", body), http.StatusOK, "")
	expect(t, e.pay(sb.APIKey, "l2", body), http.StatusTooManyRequests, "sandbox_limit")
	// A replay of the first payment still works at the cap.
	expect(t, e.pay(sb.APIKey, "l1", body), http.StatusOK, "")
}

func TestRateLimits(t *testing.T) {
	e := newEnv(t, api.Config{CreateRate: api.Rate{PerSecond: 0.001, Burst: 1}, IPRate: api.Rate{PerSecond: 1, Burst: 4},
		KeyRate: api.Rate{PerSecond: 1, Burst: 1}})
	sb := e.sandbox()
	rec := e.do(request{method: http.MethodPost, path: "/v1/sandboxes"})
	expect(t, rec, http.StatusTooManyRequests, "rate_limited")
	if rec.Header().Get("Retry-After") == "" {
		t.Fatal("no Retry-After on 429")
	}
	path := "/v1/accounts/" + sb.Accounts[0].ID
	expect(t, e.do(request{method: http.MethodGet, path: path, header: bearer(sb.APIKey)}), http.StatusOK, "")
	expect(t, e.do(request{method: http.MethodGet, path: path, header: bearer(sb.APIKey)}), http.StatusTooManyRequests, "rate_limited")
	expect(t, e.do(request{method: http.MethodGet, path: path}), http.StatusTooManyRequests, "rate_limited")
	expect(t, e.do(request{method: http.MethodGet, path: "/healthz"}), http.StatusOK, "") // probes are exempt
	e.ip = "192.0.2.2"
	expect(t, e.do(request{method: http.MethodGet, path: path}), http.StatusUnauthorized, "unauthorized")
	e.clock.advance(time.Second)
	expect(t, e.do(request{method: http.MethodGet, path: path, header: bearer(sb.APIKey)}), http.StatusOK, "")
}

func TestOverloadedAnswers429(t *testing.T) {
	e := newEnv(t, api.Config{})
	sb := e.sandbox()
	e.protocol.overloaded = true
	expect(t, e.pay(sb.APIKey, "o1", payBody(sb.Accounts[0].ID, sb.Accounts[1].ID, 1, "none")), http.StatusTooManyRequests, "overloaded")
	expect(t, e.do(request{method: http.MethodPost, path: "/v1/sandboxes"}), http.StatusTooManyRequests, "overloaded")
	// The refused request released its key, so a retry runs.
	e.protocol.overloaded = false
	expect(t, e.pay(sb.APIKey, "o1", payBody(sb.Accounts[0].ID, sb.Accounts[1].ID, 1, "none")), http.StatusOK, "")
}

func TestHealth(t *testing.T) {
	e := newEnv(t, api.Config{})
	expect(t, e.do(request{method: http.MethodGet, path: "/healthz"}), http.StatusOK, "")
	e.d.Drive(t, e.d.Ready) // the actors recover in the background
	expect(t, e.do(request{method: http.MethodGet, path: "/readyz"}), http.StatusOK, "")
	e.protocol.notReady = true
	expect(t, e.do(request{method: http.MethodGet, path: "/readyz"}), http.StatusServiceUnavailable, "unavailable")
	expect(t, e.do(request{method: http.MethodPost, path: "/healthz"}), http.StatusMethodNotAllowed, "bad_request")
	expect(t, e.do(request{method: http.MethodGet, path: "/nope"}), http.StatusNotFound, "not_found")
}

func TestHeadersAndCORS(t *testing.T) {
	e := newEnv(t, api.Config{})
	rec := e.do(request{method: http.MethodGet, path: "/healthz", header: map[string]string{"Origin": testOrigin}})
	h := rec.Header()
	if h.Get("Access-Control-Allow-Origin") != testOrigin || h.Get("X-Content-Type-Options") != "nosniff" ||
		h.Get("Cache-Control") != "no-store" || h.Get("Content-Security-Policy") == "" {
		t.Fatalf("headers = %v", h)
	}
	rec = e.do(request{method: http.MethodGet, path: "/healthz", header: map[string]string{"Origin": "https://evil.example"}})
	if rec.Header().Get("Access-Control-Allow-Origin") != "" {
		t.Fatal("CORS allowed a foreign origin")
	}
	pre := map[string]string{"Origin": testOrigin, "Access-Control-Request-Method": "POST"}
	rec = e.do(request{method: http.MethodOptions, path: "/v1/payments", header: pre})
	if rec.Code != http.StatusNoContent || !strings.Contains(rec.Header().Get("Access-Control-Allow-Headers"), "Idempotency-Key") {
		t.Fatalf("preflight = %d %v", rec.Code, rec.Header())
	}
}

func TestCleanupDeletesExpiredSandboxes(t *testing.T) {
	checkCleanupDeletesExpiredSandboxes(t, newEnv(t, api.Config{}))
}

func checkCleanupDeletesExpiredSandboxes(t *testing.T, e *env) {
	sb := e.sandbox()
	if n, err := e.srv.Cleanup(t.Context()); err != nil || n != 0 {
		t.Fatalf("cleanup before expiry = %d, %v", n, err)
	}
	e.clock.advance(api.DefaultSandboxTTL)
	if n, err := e.srv.Cleanup(t.Context()); err != nil || n != 1 {
		t.Fatalf("cleanup after expiry = %d, %v", n, err)
	}
	if _, err := e.repo.Account(t.Context(), mustAccount(t, sb.Accounts[0].ID)); err == nil {
		t.Fatal("account kept after its sandbox expired")
	}
}

// TestFailedAuthenticationIsRateLimited checks that an address that keeps
// presenting bad keys is refused with 429 before its key is checked, and
// that the refusal ends once its bucket refills.
func TestFailedAuthenticationIsRateLimited(t *testing.T) {
	e := newEnv(t, api.Config{AuthFailRate: api.Rate{PerSecond: 1, Burst: 3}})
	sb := e.sandbox()
	bad := bearer("sk_sbx_0000000000000000_" + strings.Repeat("0", 64))
	get := func(h map[string]string) *httptest.ResponseRecorder {
		return e.do(request{method: http.MethodGet, path: "/v1/accounts/" + sb.Accounts[0].ID, header: h})
	}
	for range 3 {
		expect(t, get(bad), http.StatusUnauthorized, "unauthorized")
	}
	expect(t, get(bad), http.StatusTooManyRequests, "rate_limited")
	expect(t, get(bearer(sb.APIKey)), http.StatusTooManyRequests, "rate_limited")
	e.clock.advance(time.Second)
	expect(t, get(bearer(sb.APIKey)), http.StatusOK, "")
	e.ip = "192.0.2.99" // another address is not affected
	expect(t, get(bad), http.StatusUnauthorized, "unauthorized")
}

func mustAccount(t *testing.T, s string) core.AccountID {
	t.Helper()
	a, ok := api.ParseAccount(s)
	if !ok {
		t.Fatalf("bad account id %q", s)
	}
	return a
}
