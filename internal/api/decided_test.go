package api_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/api"
	"github.com/shAsh-cy/switchyard/internal/api/memrepo"
	"github.com/shAsh-cy/switchyard/internal/runtime/runtimetest"
)

// decidedPayments is the number of payments checkStatusNeverChanges runs
// at once.
const decidedPayments = 16

// get serves GET path without validating the response, so that it may run
// on another goroutine; call e.validate on the test goroutine afterwards.
func (e *env) get(ctx context.Context, key, path string) (*http.Request, *httptest.ResponseRecorder) {
	req := httptest.NewRequestWithContext(ctx, http.MethodGet, baseURL+path, nil)
	req.RemoteAddr = e.ip + ":40000"
	req.Header.Set("Authorization", "Bearer "+key)
	rec := httptest.NewRecorder()
	e.handler.ServeHTTP(rec, req)
	return req, rec
}

// decidedReads are the answers one payment got: the POST that started it,
// a replay of that POST, and a GET, each sent as soon as the one before
// answered.
type decidedReads struct {
	reqs [3]*http.Request
	recs [3]*httptest.ResponseRecorder
}

// decidedConfig lets every request of checkStatusNeverChanges through the
// rate limits, which it exceeds by sending them at once from one address
// with one key.
var decidedConfig = api.Config{IPRate: api.Rate{PerSecond: 1000, Burst: 1000},
	KeyRate: api.Rate{PerSecond: 1000, Burst: 1000}}

func TestStatusNeverChanges(t *testing.T) {
	checkStatusNeverChanges(t, newEnvOn(t, decidedConfig, memrepo.New(), runtimetest.RealRoles()))
}

// checkStatusNeverChanges runs payments at once on the internal/core
// actors, which answer COMPLETED at CREDIT_POSTED (ADR 0024). Each POST
// answers a terminal status; its replay, a GET right after it, and a GET
// once the switch has reached its terminal state report the same status.
func checkStatusNeverChanges(t *testing.T, e *env) {
	sb := e.sandbox()
	reads := make([]decidedReads, decidedPayments)
	var wg sync.WaitGroup
	for i := range reads {
		scenario := "none"
		if i%4 == 3 {
			scenario = "beneficiary_declines"
		}
		body := payBody(sb.Accounts[0].ID, sb.Accounts[1+i%5].ID, int64(100+i), scenario)
		idem := fmt.Sprintf("decided-%d", i)
		wg.Go(func() {
			r := &reads[i]
			r.reqs[0], r.recs[0] = e.serve(t.Context(), sb.APIKey, idem, body)
			r.reqs[1], r.recs[1] = e.serve(t.Context(), sb.APIKey, idem, body)
			var p paymentFull
			if json.Unmarshal(r.recs[0].Body.Bytes(), &p) == nil && p.ID != "" {
				r.reqs[2], r.recs[2] = e.get(t.Context(), sb.APIKey, "/v1/payments/"+p.ID)
			}
		})
	}
	wg.Wait()
	for i := range reads {
		r := &reads[i]
		if r.recs[2] == nil {
			t.Fatalf("payment %d: POST answered %d %s", i, r.recs[0].Code, r.recs[0].Body)
		}
		var first paymentFull
		for j := range r.recs {
			e.validate(r.reqs[j], r.recs[j])
			expect(t, r.recs[j], http.StatusOK, "")
			p := decode[paymentFull](t, r.recs[j])
			if j == 0 {
				first = p
				if p.Status == "PENDING" {
					t.Fatalf("payment %d: POST answered PENDING", i)
				}
			}
			if p.ID != first.ID || p.Status != first.Status {
				t.Fatalf("payment %d: read %d is %s %s, POST answered %s %s", i, j, p.ID, p.Status, first.ID, first.Status)
			}
		}
		txn, _ := api.ParsePayment(first.ID)
		e.d.Settle(t, txn)
		final := decode[payment](t, e.do(request{method: http.MethodGet, path: "/v1/payments/" + first.ID,
			header: bearer(sb.APIKey)}))
		if n := len(final.Transitions); final.Status != first.Status || n == 0 || final.Transitions[n-1].State != first.Status {
			t.Fatalf("payment %d: finished as %+v, POST answered %s", i, final, first.Status)
		}
	}
}
