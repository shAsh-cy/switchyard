package api_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/shAsh-cy/switchyard/internal/api"
	"github.com/shAsh-cy/switchyard/internal/api/memrepo"
	"github.com/shAsh-cy/switchyard/internal/api/repotest"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/runtime/runtimetest"
)

// sameKeyRequests is how many requests with one Idempotency-Key the
// concurrency checks send at once; with the sandbox and the reads around
// them it stays within the default per-key burst.
const sameKeyRequests = 8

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

// serveTogether serves one payment request per body, all with the key
// idem and at the same time, and validates every response on the test
// goroutine once all have answered.
func (e *env) serveTogether(t *testing.T, key, idem string, bodies []string) []*httptest.ResponseRecorder {
	t.Helper()
	reqs := make([]*http.Request, len(bodies))
	recs := make([]*httptest.ResponseRecorder, len(bodies))
	start := make(chan struct{})
	var wg sync.WaitGroup
	for i, b := range bodies {
		wg.Go(func() {
			<-start
			reqs[i], recs[i] = e.serve(t.Context(), key, idem, b)
		})
	}
	close(start)
	wg.Wait()
	for i := range recs {
		e.validate(reqs[i], recs[i])
	}
	return recs
}

// settled waits for payment id to reach a terminal status and returns it.
func (e *env) settled(t *testing.T, key, id string) paymentFull {
	t.Helper()
	rec := e.do(request{method: http.MethodGet, path: "/v1/payments/" + id + "?wait=10", header: bearer(key)})
	expect(t, rec, http.StatusOK, "")
	p := decode[paymentFull](t, rec)
	if p.Status == "PENDING" {
		t.Fatalf("payment %s still pending", id)
	}
	return p
}

func TestConcurrentSameKeyAndBody(t *testing.T) {
	checkConcurrentSameKeyAndBody(t, newEnvOn(t, api.Config{}, memrepo.New(), runtimetest.RealRoles()))
}

// checkConcurrentSameKeyAndBody sends one request several times at once.
// Every copy answers with the same payment and an outcome consistent with
// its final one, at least one of them is the request that started it, and
// the payer is debited once.
func checkConcurrentSameKeyAndBody(t *testing.T, e *env) {
	sb := e.sandbox()
	const amount = 300
	body := payBody(sb.Accounts[0].ID, sb.Accounts[3].ID, amount, "none")
	bodies := make([]string, sameKeyRequests)
	for i := range bodies {
		bodies[i] = body
	}
	recs := e.serveTogether(t, sb.APIKey, "together", bodies)
	answers := make([]paymentFull, len(recs))
	started := 0
	for i, rec := range recs {
		expect(t, rec, http.StatusOK, "")
		answers[i] = decode[paymentFull](t, rec)
		if rec.Header().Get("Idempotent-Replayed") == "" {
			started++
		}
	}
	if started == 0 {
		t.Fatal("every copy was answered as a replay; none started the payment")
	}
	final := e.settled(t, sb.APIKey, answers[0].ID)
	for _, a := range answers {
		samePayment(t, a, final)
	}
	if final.Amount != amount {
		t.Fatalf("payment = %+v", final)
	}
	if a := e.account(sb.APIKey, sb.Accounts[0].ID, ""); a.Available != int64(api.DefaultOpening)-amount {
		t.Fatalf("payer debited other than once: %+v", a)
	}
}

func TestConcurrentSameKeyOtherBodies(t *testing.T) {
	checkConcurrentSameKeyOtherBodies(t, newEnvOn(t, api.Config{}, memrepo.New(), runtimetest.RealRoles()))
}

// checkConcurrentSameKeyOtherBodies sends requests with one key and
// different amounts at once. The PSP keeps the first body it receives:
// exactly one request answers with a payment of its own amount, every
// other one is refused with idempotency_key_mismatch, and the payer is
// debited only the winner's amount.
func checkConcurrentSameKeyOtherBodies(t *testing.T, e *env) {
	sb := e.sandbox()
	const base = 100
	bodies := make([]string, sameKeyRequests)
	for i := range bodies {
		bodies[i] = payBody(sb.Accounts[0].ID, sb.Accounts[3].ID, int64(base+i), "none")
	}
	recs := e.serveTogether(t, sb.APIKey, "contested", bodies)
	var won []paymentFull
	for i, rec := range recs {
		if rec.Code != http.StatusOK {
			expect(t, rec, http.StatusUnprocessableEntity, "idempotency_key_mismatch")
			continue
		}
		p := decode[paymentFull](t, rec)
		if p.Amount != int64(base+i) {
			t.Fatalf("request for %d answered with %+v", base+i, p)
		}
		won = append(won, p)
	}
	if len(won) != 1 {
		t.Fatalf("%d requests answered with a payment, want exactly 1: %+v", len(won), won)
	}
	e.settled(t, sb.APIKey, won[0].ID)
	if a := e.account(sb.APIKey, sb.Accounts[0].ID, ""); a.Available != int64(api.DefaultOpening)-won[0].Amount {
		t.Fatalf("payer = %+v, want debited %d once", a, won[0].Amount)
	}
}

// errCrash is the error of a storage write cut short by a crash.
var errCrash = errors.New("crash before the commit")

// crashingStore is an actor's storage whose next Update, once armed,
// fails without writing anything, as a crash before the commit would.
type crashingStore struct {
	core.Storage
	armed *atomic.Bool
}

func (s crashingStore) Update(b *core.Batch) error {
	if s.armed.CompareAndSwap(true, false) {
		return errCrash
	}
	return s.Storage.Update(b)
}

// crashTestSubmit bounds the first request's wait for the PSP in the crash
// tests: long enough for a loaded machine to accept a payment, short
// enough not to slow the test.
const crashTestSubmit = time.Second

func TestCrashBeforePSPCommitResolvesOnRetry(t *testing.T) {
	checkCrashBeforePSPCommit(t, memrepo.New())
}

// checkCrashBeforePSPCommit accepts a payment request and then crashes the
// PSP before it commits the request: its write fails, the runtime drops
// the drain and rebuilds the PSP from storage, and the request is lost.
// The client gets no payment and retries with the same key; the retry
// makes exactly one payment, and a further repeat answers with it.
func checkCrashBeforePSPCommit(t *testing.T, repo repotest.Repo) {
	var armed atomic.Bool
	mem := runtimetest.MemStores()
	stores := func(n core.NodeID) (core.Storage, error) {
		s, err := mem(n)
		if err != nil || n != core.NodePSP {
			return s, err
		}
		return crashingStore{Storage: s, armed: &armed}, nil
	}
	e := newEnvStores(t, api.Config{SubmitTimeout: crashTestSubmit}, repo, runtimetest.RealRoles(), stores)
	sb := e.sandbox()
	const amount = 400
	body := payBody(sb.Accounts[0].ID, sb.Accounts[3].ID, amount, "none")
	armed.Store(true)
	expect(t, e.pay(sb.APIKey, "crash", body), http.StatusServiceUnavailable, "unavailable")
	if armed.Load() {
		t.Fatal("the PSP never tried to commit the request")
	}
	retry := e.pay(sb.APIKey, "crash", body)
	expect(t, retry, http.StatusOK, "")
	if retry.Header().Get("Idempotent-Replayed") != "" {
		t.Fatal("the retry was answered as a replay of a request the PSP lost")
	}
	checkOnePayment(t, e, sb, "crash", body, decode[paymentFull](t, retry), amount)
}

// checkOnePayment checks that the payment p made for key and body settles,
// that a repeat answers with it, and that the payer was debited once.
func checkOnePayment(t *testing.T, e *env, sb sandboxCreated, key, body string, p paymentFull, amount int64) {
	t.Helper()
	final := e.settled(t, sb.APIKey, p.ID)
	samePayment(t, p, final)
	again := e.pay(sb.APIKey, key, body)
	expect(t, again, http.StatusOK, "")
	if again.Header().Get("Idempotent-Replayed") != "true" {
		t.Fatal("the repeat was not answered as a replay")
	}
	samePayment(t, final, decode[paymentFull](t, again))
	if a := e.account(sb.APIKey, sb.Accounts[0].ID, ""); a.Available != int64(api.DefaultOpening)-amount {
		t.Fatalf("payer = %+v, want debited %d once", a, amount)
	}
}

// loseAfterAdmit is the API's Protocol, which, once armed, cancels the
// request whose ClientPay it has just admitted, as if the API process had
// lost the request after accepting it.
type loseAfterAdmit struct {
	api.Protocol
	cancel atomic.Pointer[context.CancelFunc]
}

func (p *loseAfterAdmit) Admit(m *core.Message) error {
	err := p.Protocol.Admit(m)
	if m.Kind != core.MsgClientPay {
		return err
	}
	if c := p.cancel.Swap(nil); c != nil {
		(*c)()
	}
	return err
}

func TestRequestLostAfterAcceptResolvesOnRetry(t *testing.T) {
	checkRequestLostAfterAccept(t, memrepo.New())
}

// checkRequestLostAfterAccept accepts a payment request and loses it
// before the PSP commits it: the API holds no record of it and has written
// no payment row. The PSP goes on to commit and run the payment. A retry
// with the same key answers with that payment, without making another.
func checkRequestLostAfterAccept(t *testing.T, repo repotest.Repo) {
	var lose *loseAfterAdmit
	e := newEnvStores(t, api.Config{}, repo, runtimetest.RealRoles(), runtimetest.MemStores(), func(d *api.Deps) {
		lose = &loseAfterAdmit{Protocol: d.Protocol}
		d.Protocol = lose
	})
	sb := e.sandbox()
	const amount = 500
	body := payBody(sb.Accounts[0].ID, sb.Accounts[3].ID, amount, "none")
	ctx, cancel := context.WithCancel(t.Context())
	lose.cancel.Store(&cancel)
	// Nobody reads the lost request's answer.
	e.serve(ctx, sb.APIKey, "lost", body)
	if lose.cancel.Load() != nil {
		t.Fatal("the request was never admitted")
	}
	// The client retries after the PSP has committed the lost request. A
	// retry that arrives while the PSP is still committing it waits on the
	// same transaction too, but may answer without Idempotent-Replayed.
	e.d.Drive(t, e.d.Quiet)
	retry := e.pay(sb.APIKey, "lost", body)
	expect(t, retry, http.StatusOK, "")
	if retry.Header().Get("Idempotent-Replayed") != "true" {
		t.Fatal("the retry did not find the payment the PSP started for the lost request")
	}
	checkOnePayment(t, e, sb, "lost", body, decode[paymentFull](t, retry), amount)
}

// TestTimeoutsCoverTheSlowestRequest checks the budget behind the HTTP
// write timeout: it covers the cap's question to the PSP, the submit, the
// longest wait, and the repository calls around them.
func TestTimeoutsCoverTheSlowestRequest(t *testing.T) {
	c := api.Config{}
	if c.WriteTimeout() <= 2*api.DefaultSubmitTimeout+api.DefaultMaxWait+2*api.DefaultStoreTimeout {
		t.Fatalf("write timeout %v does not cover two submits, the wait, and the store calls around them", c.WriteTimeout())
	}
}
