package api

import (
	"encoding/json"
	"strings"
	"testing"
)

// TestDecodeProblemHidesGoTypes decodes bad payment bodies and checks that
// the problem detail names the JSON field and type, never a Go type or
// struct.
func TestDecodeProblemHidesGoTypes(t *testing.T) {
	cases := map[string]string{
		`{"amount":"12"}`:   `field "amount" must be an integer, not a string`,
		`{"amount":1.5}`:    `field "amount" must be an integer, not a number`,
		`{"payer":7}`:       `field "payer" must be a string, not a number`,
		`{"payer":[1]}`:     `field "payer" must be a string, not an array`,
		`{"scenario":true}`: `field "scenario" must be a string, not true or false`,
		`[]`:                `request body must be a JSON object`,
		`{"extra":1}`:       `unknown field "extra"`,
		`{"payer":`:         `request body is empty or ends before the JSON object does`,
		`payer=1`:           `request body is not valid JSON (error at byte 1)`,
	}
	for body, want := range cases {
		dec := json.NewDecoder(strings.NewReader(body))
		dec.DisallowUnknownFields()
		var dst paymentRequestJSON
		err := dec.Decode(&dst)
		if err == nil {
			t.Fatalf("%s decoded", body)
		}
		got := decodeProblem(err).Detail
		if got != want {
			t.Errorf("%s: detail %q, want %q", body, got, want)
		}
		for _, leak := range []string{"Go", "int64", "paymentRequestJSON", "struct", "json:"} {
			if strings.Contains(got, leak) {
				t.Errorf("%s: detail %q contains %q", body, got, leak)
			}
		}
	}
}
