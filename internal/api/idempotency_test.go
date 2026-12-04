package api_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/shAsh-cy/switchyard/internal/api"
	"github.com/shAsh-cy/switchyard/internal/api/memrepo"
)

// serve serves a payment request with ctx without validating the
// response, so that it may run on another goroutine; call e.validate on
// the test goroutine afterwards.
func (e *env) serve(ctx context.Context, key, idem, body string) (*http.Request, *httptest.ResponseRecorder) {
	req := httptest.NewRequestWithContext(ctx, http.MethodPost, baseURL+"/v1/payments?wait=5s", strings.NewReader(body))
	req.RemoteAddr = e.ip + ":40000"
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+key)
	req.Header.Set("Idempotency-Key", idem)
	rec := httptest.NewRecorder()
	e.handler.ServeHTTP(rec, req)
	return req, rec
}

// cutShortRepo is a memrepo whose Begin, like a database client whose
// context ends while COMMIT is in flight, commits and then reports the
// context's error.
type cutShortRepo struct{ *memrepo.Repo }

func (r cutShortRepo) Begin(ctx context.Context, rec api.IdemRecord, now time.Time) (api.IdemRecord, api.BeginOutcome, error) {
	got, outcome, err := r.Repo.Begin(ctx, rec, now)
	if ctx.Err() != nil {
		return api.IdemRecord{}, 0, ctx.Err()
	}
	return got, outcome, err
}

// TestCancelledRequestReleasesKey checks that a request whose client went
// away does not leave its idempotency key locked: the retry runs at once,
// without waiting for the lock to expire, and the payment is made once.
func TestCancelledRequestReleasesKey(t *testing.T) {
	e := newEnvWith(t, api.Config{}, cutShortRepo{memrepo.New()})
	sb := e.sandbox()
	body := payBody(sb.Accounts[0].ID, sb.Accounts[3].ID, 250, "none")
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	req, rec := e.serve(ctx, sb.APIKey, "cancelled", body)
	e.validate(req, rec)
	expect(t, rec, http.StatusServiceUnavailable, "unavailable")

	retry := e.pay(sb.APIKey, "cancelled", body)
	expect(t, retry, http.StatusOK, "")
	if retry.Header().Get("Idempotent-Replayed") != "" {
		t.Fatal("the cancelled request's response was stored and replayed")
	}
	if a := e.account(sb.APIKey, sb.Accounts[0].ID, ""); a.Available != int64(api.DefaultOpening)-250 {
		t.Fatalf("payment not applied exactly once: %+v", a)
	}
}

// blockingPayments is a memrepo whose first CreatePayment waits for
// release, holding a payment request in the middle of its execution.
type blockingPayments struct {
	*memrepo.Repo
	calls   *atomic.Int32
	entered chan struct{}
	release chan struct{}
}

func (r blockingPayments) CreatePayment(ctx context.Context, p api.Payment) error {
	if r.calls.Add(1) == 1 {
		r.entered <- struct{}{}
		<-r.release
	}
	return r.Repo.CreatePayment(ctx, p)
}

// TestRetryDoesNotTakeOverRunningRequest checks that the idempotency lock
// outlasts a slow request: a retry sent while the first request still runs
// is refused, even later than the old 21 s lock, so the payment never
// executes twice at once.
func TestRetryDoesNotTakeOverRunningRequest(t *testing.T) {
	repo := blockingPayments{Repo: memrepo.New(), calls: &atomic.Int32{}, entered: make(chan struct{}, 1),
		release: make(chan struct{})}
	unblock := sync.OnceFunc(func() { close(repo.release) })
	t.Cleanup(unblock)
	e := newEnvWith(t, api.Config{}, repo)
	sb := e.sandbox()
	body := payBody(sb.Accounts[0].ID, sb.Accounts[3].ID, 250, "none")
	type served struct {
		req *http.Request
		rec *httptest.ResponseRecorder
	}
	first := make(chan served, 1)
	go func() {
		req, rec := e.serve(t.Context(), sb.APIKey, "slow", body)
		first <- served{req, rec}
	}()
	<-repo.entered

	const elapsed = 22 * time.Second
	e.clock.advance(elapsed)
	retry := e.pay(sb.APIKey, "slow", body)
	expect(t, retry, http.StatusConflict, "idempotency_key_in_use")
	want := strconv.Itoa(int((api.Config{}.LockTimeout() - elapsed) / time.Second))
	if got := retry.Header().Get("Retry-After"); got != want {
		t.Fatalf("Retry-After = %q, want %q", got, want)
	}

	unblock()
	f := <-first
	e.validate(f.req, f.rec)
	expect(t, f.rec, http.StatusOK, "")
	again := e.pay(sb.APIKey, "slow", body)
	expect(t, again, http.StatusOK, "")
	if again.Header().Get("Idempotent-Replayed") != "true" {
		t.Fatal("the completed request was not replayed")
	}
}

// TestLockOutlastsRequest checks the budget behind the lock: the HTTP
// write timeout covers the lock, and the lock covers the longest wait.
func TestLockOutlastsRequest(t *testing.T) {
	c := api.Config{}
	if c.LockTimeout() <= api.DefaultSubmitTimeout+api.DefaultMaxWait+2*api.DefaultStoreTimeout {
		t.Fatalf("lock %v does not cover submit, wait, and the store calls around them", c.LockTimeout())
	}
	if c.WriteTimeout() <= c.LockTimeout() {
		t.Fatalf("write timeout %v ends before the lock %v", c.WriteTimeout(), c.LockTimeout())
	}
}
