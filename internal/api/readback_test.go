package api_test

import (
	"net/http"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/api"
)

func TestPaymentReadsBackAsCreated(t *testing.T) { checkPaymentReadsBack(t, newEnv(t, api.Config{})) }

// checkPaymentReadsBack checks that POST /v1/payments, which answers from
// the runtime's audit trail, and a later GET, which reads the read model,
// return the same document, timestamps included.
func checkPaymentReadsBack(t *testing.T, e *env) {
	sb := e.sandbox()
	for i, scenario := range []string{"none", "beneficiary_declines"} {
		rec := e.pay(sb.APIKey, "rb"+string(rune('a'+i)), payBody(sb.Accounts[0].ID, sb.Accounts[2].ID, 5, scenario))
		expect(t, rec, http.StatusOK, "")
		created := rec.Body.String()
		p := decode[payment](t, rec)
		got := e.do(request{method: http.MethodGet, path: "/v1/payments/" + p.ID, header: bearer(sb.APIKey)})
		expect(t, got, http.StatusOK, "")
		if got.Body.String() != created {
			t.Fatalf("%s: read back\n%s\nwant\n%s", scenario, got.Body, created)
		}
	}
}
