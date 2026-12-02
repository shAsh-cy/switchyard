package api_test

import (
	"net/http"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/api"
	"github.com/shAsh-cy/switchyard/internal/api/memrepo"
	"github.com/shAsh-cy/switchyard/internal/runtime/runtimetest"
)

// TestScenarioPayeesOnRealActors creates one payment per scenario through
// the API on the internal/core actors, drives their deadlines on the
// manual clock, and reads the outcome back. It is skipped while the actors
// are stubs.
func TestScenarioPayeesOnRealActors(t *testing.T) {
	e := newEnvOn(t, api.Config{}, memrepo.New(), runtimetest.RealRoles(t))
	sb := e.sandbox()
	payer, payee := sb.Accounts[0].ID, sb.Accounts[4].ID
	cases := []struct {
		scenario string
		amount   int64
		want     string
	}{
		{"none", 100_00, "COMPLETED"},
		{"none", int64(api.DefaultOpening) * 2, "FAILED"},
		{"beneficiary_declines", 100_00, "REVERSED"},
		{"credit_timeout", 100_00, "REVERSED"},
		{"credit_result_lost", 100_00, "COMPLETED"},
	}
	for _, c := range cases {
		t.Run(c.scenario+" "+c.want, func(t *testing.T) {
			h := bearer(sb.APIKey)
			h["Idempotency-Key"] = c.scenario + "-" + c.want
			rec := e.do(request{method: http.MethodPost, path: "/v1/payments?wait=0", header: h,
				body: payBody(payer, payee, c.amount, c.scenario)})
			expect(t, rec, http.StatusOK, "")
			p := decode[payment](t, rec)
			txn, _ := api.ParsePayment(p.ID)
			e.d.Settle(t, txn)
			rec = e.do(request{method: http.MethodGet, path: "/v1/payments/" + p.ID, header: bearer(sb.APIKey)})
			if got := decode[payment](t, rec); got.Status != c.want {
				t.Fatalf("status = %s, want %s; transitions %+v", got.Status, c.want, got.Transitions)
			}
		})
	}
}
