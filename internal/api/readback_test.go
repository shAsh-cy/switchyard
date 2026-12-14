package api_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/api"
)

func TestPaymentReadsBackAsCreated(t *testing.T) { checkPaymentReadsBack(t, newEnv(t, api.Config{})) }

// checkPaymentReadsBack checks that POST /v1/payments, which answers from
// the runtime's audit trail, and a later GET, which reads the read model,
// return the same document, timestamps included. The one difference
// allowed is the switch's last commit of a completed payment: POST answers
// at CREDIT_POSTED, which decides COMPLETED, and a GET may already show
// the COMPLETED transition that follows it.
func checkPaymentReadsBack(t *testing.T, e *env) {
	sb := e.sandbox()
	for i, scenario := range []string{"none", "beneficiary_declines"} {
		rec := e.pay(sb.APIKey, "rb"+string(rune('a'+i)), payBody(sb.Accounts[0].ID, sb.Accounts[2].ID, 5, scenario))
		expect(t, rec, http.StatusOK, "")
		created := rec.Body.Bytes()
		p := decode[payment](t, rec)
		got := e.do(request{method: http.MethodGet, path: "/v1/payments/" + p.ID, header: bearer(sb.APIKey)})
		expect(t, got, http.StatusOK, "")
		if !readsBack(t, created, got.Body.Bytes()) {
			t.Fatalf("%s: read back\n%s\nwant\n%s", scenario, got.Body, created)
		}
	}
}

// readsBack reports whether the payment document got is created, or
// created followed by the COMPLETED transition after CREDIT_POSTED.
func readsBack(t *testing.T, created, got []byte) bool {
	t.Helper()
	var c, g map[string]json.RawMessage
	if json.Unmarshal(created, &c) != nil || json.Unmarshal(got, &g) != nil || len(c) != len(g) {
		return false
	}
	for k, v := range c {
		if k != "transitions" && !bytes.Equal(v, g[k]) {
			return false
		}
	}
	var ct, gt []json.RawMessage
	if json.Unmarshal(c["transitions"], &ct) != nil || json.Unmarshal(g["transitions"], &gt) != nil ||
		len(gt) < len(ct) || len(gt) > len(ct)+1 || len(ct) == 0 {
		return false
	}
	for i := range ct {
		if !bytes.Equal(ct[i], gt[i]) {
			return false
		}
	}
	if len(gt) == len(ct) {
		return true
	}
	var last, extra transition
	return json.Unmarshal(ct[len(ct)-1], &last) == nil && json.Unmarshal(gt[len(ct)], &extra) == nil &&
		last.State == "CREDIT_POSTED" && extra.State == "COMPLETED"
}
