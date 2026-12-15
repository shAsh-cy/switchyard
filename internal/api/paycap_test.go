package api_test

import (
	"context"
	"net/http"
	"sync/atomic"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/api"
	"github.com/shAsh-cy/switchyard/internal/api/memrepo"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/runtime/runtimetest"
)

// countingPayments counts CountPayments calls.
type countingPayments struct {
	api.PaymentRepo
	counts atomic.Int64
}

func (c *countingPayments) CountPayments(ctx context.Context, sandbox core.TenantID) (int, error) {
	c.counts.Add(1)
	return c.PaymentRepo.CountPayments(ctx, sandbox) //nolint:wrapcheck // a test double
}

// TestPaymentCapCountsRowsOnlyAtTheEdges checks that a sandbox's rows are
// counted for its first payment and again at the cap, not for every
// payment below it, and that the cap still refuses a new key and answers
// a repeat.
func TestPaymentCapCountsRowsOnlyAtTheEdges(t *testing.T) {
	repo := memrepo.New()
	payments := &countingPayments{PaymentRepo: repo}
	e := newEnvStores(t, api.Config{PaymentsPerSandbox: 3}, repo, runtimetest.FakeRoles(), runtimetest.MemStores(),
		func(d *api.Deps) { d.Payments = payments })
	sb := e.sandbox()
	body := payBody(sb.Accounts[0].ID, sb.Accounts[1].ID, 1, "none")
	for _, key := range []string{"c1", "c2", "c3"} {
		expect(t, e.pay(sb.APIKey, key, body), http.StatusOK, "")
	}
	if n := payments.counts.Load(); n != 1 {
		t.Fatalf("%d counts below the cap, want 1", n)
	}
	expect(t, e.pay(sb.APIKey, "c4", body), http.StatusTooManyRequests, "sandbox_limit")
	expect(t, e.pay(sb.APIKey, "c1", body), http.StatusOK, "")
	if n := payments.counts.Load(); n != 3 {
		t.Fatalf("%d counts, want 3: one at first and one per request at the cap", n)
	}
}
