package api_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/api"
	"github.com/shAsh-cy/switchyard/internal/api/memrepo"
	"github.com/shAsh-cy/switchyard/internal/api/repotest"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/runtime"
	"github.com/shAsh-cy/switchyard/internal/runtime/runtimetest"
)

// TestScenarioPayeesOnRealActors creates one payment per scenario through
// the API on the internal/core actors, drives their deadlines on the
// manual clock, and reads the outcome and its audit trail back.
func TestScenarioPayeesOnRealActors(t *testing.T) {
	checkScenarioPayees(t, newEnvOn(t, api.Config{}, memrepo.New(), runtimetest.RealRoles()))
}

func checkScenarioPayees(t *testing.T, e *env) {
	t.Helper()
	sb := e.sandbox()
	payer, payee := sb.Accounts[0].ID, sb.Accounts[4].ID
	cases := []struct {
		scenario string
		amount   int64
		want     string
		via      string // a switch state the trail must contain
	}{
		{"none", 100_00, "COMPLETED", "CREDIT_POSTED"},
		{"none", int64(api.DefaultOpening) * 2, "FAILED", "INITIATED"},
		{"beneficiary_declines", 100_00, "REVERSED", "REVERSAL_PENDING"},
		{"credit_timeout", 100_00, "REVERSED", "CREDIT_UNCERTAIN"},
		{"credit_result_lost", 100_00, "COMPLETED", "CREDIT_UNCERTAIN"},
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
			got := decode[payment](t, rec)
			if got.Status != c.want || !hasState(got.Transitions, c.via) {
				t.Fatalf("status = %s, want %s via %s; transitions %+v", got.Status, c.want, c.via, got.Transitions)
			}
		})
	}
}

// TestScenarioRegistryFreedAndBounded runs a scenario payment that fails
// on a declined reserve, which has no commit or void reply, and checks
// that the registry forgets it; then fills the registry and checks that a
// scenario payment is refused with a retryable 503 rather than run without
// its scenario, while a normal payment still runs.
func TestScenarioRegistryFreedAndBounded(t *testing.T) {
	e := newEnvOn(t, api.Config{}, memrepo.New(), runtimetest.RealRoles())
	sb := e.sandbox()
	payer, payee := sb.Accounts[0].ID, sb.Accounts[4].ID
	pay := func(idem string, amount int64, scenario string) *httptest.ResponseRecorder {
		h := bearer(sb.APIKey)
		h["Idempotency-Key"] = idem
		return e.do(request{method: http.MethodPost, path: "/v1/payments?wait=0", header: h,
			body: payBody(payer, payee, amount, scenario)})
	}
	rec := pay("declined", int64(api.DefaultOpening)*2, "credit_timeout")
	expect(t, rec, http.StatusOK, "")
	txn, _ := api.ParsePayment(decode[payment](t, rec).ID)
	e.d.Settle(t, txn)
	if n := e.d.Scenarios.Pending(); n != 0 {
		t.Fatalf("%d scenario payments still registered after the payment failed", n)
	}
	filled := 0
	for e.d.Scenarios.Expect(core.IdemKey(1_000_000+filled), 0, runtime.ScenarioCreditTimeout) == nil {
		filled++
	}
	rec = pay("full", 100, "credit_timeout")
	expect(t, rec, http.StatusServiceUnavailable, "unavailable")
	if rec.Header().Get("Retry-After") == "" {
		t.Fatal("no Retry-After on a full scenario registry")
	}
	expect(t, pay("normal", 100, "none"), http.StatusOK, "")
}

func hasState(ts []transition, state string) bool {
	for _, x := range ts {
		if x.State == state {
			return true
		}
	}
	return false
}

// TestRestoreScenarios binds the scenario of a stored payment without an
// outcome, as the server does at startup, and checks that it takes effect.
func TestRestoreScenarios(t *testing.T) {
	ctx := context.Background()
	repo := memrepo.New()
	const lost, settled core.TxnID = 7, 8
	for _, id := range []core.TxnID{lost, settled} {
		p := api.Payment{ID: id, Sandbox: 1, Scenario: runtime.ScenarioCreditResultLost, CreatedAt: runtimetest.Start}
		if err := repotest.CreatePayment(ctx, repo, p); err != nil {
			t.Fatal(err)
		}
	}
	if err := repo.Apply(ctx, []api.Change{api.OutcomeChange(settled, core.StatusCompleted)}); err != nil {
		t.Fatal(err)
	}
	sc := runtime.NewScenarios(scenarioCapacity)
	if n, err := api.RestoreScenarios(ctx, repo, sc, scenarioCapacity); err != nil || n != 1 {
		t.Fatalf("restored %d, %v", n, err)
	}
	reply := func(txn core.TxnID) core.Message {
		return core.Message{Kind: core.MsgCreditReply, Txn: txn, From: core.BankNode(1), To: core.NodeSwitch}
	}
	if out := sc.Intercept(reply(lost), nil); len(out) != 0 {
		t.Fatalf("credit reply of a restored credit_result_lost payment delivered: %+v", out)
	}
	if out := sc.Intercept(reply(settled), nil); len(out) != 1 {
		t.Fatalf("credit reply of a settled payment = %+v", out)
	}
}

const scenarioCapacity = 10
