package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"time"
)

// Code is a stable problem code from api/openapi.yaml Problem.code.
type Code string

// Problem codes.
const (
	CodeBadRequest       Code = "bad_request"
	CodeUnauthorized     Code = "unauthorized"
	CodeForbidden        Code = "forbidden"
	CodeNotFound         Code = "not_found"
	CodeIdemInUse        Code = "idempotency_key_in_use"
	CodeIdemMismatch     Code = "idempotency_key_mismatch"
	CodePayloadTooLarge  Code = "payload_too_large"
	CodeValidationFailed Code = "validation_failed"
	CodeRateLimited      Code = "rate_limited"
	CodeSandboxLimit     Code = "sandbox_limit"
	CodeOverloaded       Code = "overloaded"
	CodeUnavailable      Code = "unavailable"
	CodeInternal         Code = "internal"
)

// Problem is an RFC 9457 problem detail with a stable code. It is also an
// error, so helpers can return it to the handler adapter.
type Problem struct {
	Type   string `json:"type"`
	Title  string `json:"title"`
	Status int    `json:"status"`
	Detail string `json:"detail,omitempty"`
	Code   Code   `json:"code"`
	// RetryAfter, when positive, is sent as the Retry-After header.
	RetryAfter time.Duration `json:"-"`
}

// Error implements error.
func (p *Problem) Error() string { return fmt.Sprintf("%d %s: %s", p.Status, p.Code, p.Detail) }

func problem(status int, code Code, detail string) *Problem {
	return &Problem{Type: "about:blank", Title: http.StatusText(status), Status: status, Code: code, Detail: detail}
}

func retryLater(status int, code Code, detail string, after time.Duration) *Problem {
	p := problem(status, code, detail)
	p.RetryAfter = after
	return p
}

func writeProblem(w http.ResponseWriter, p *Problem) {
	h := w.Header()
	h.Set("Content-Type", "application/problem+json")
	if p.RetryAfter > 0 {
		h.Set("Retry-After", strconv.Itoa(retrySeconds(p.RetryAfter)))
	}
	w.WriteHeader(p.Status)
	_ = json.NewEncoder(w).Encode(p)
}

// retrySeconds rounds d up to whole seconds, at least 1.
func retrySeconds(d time.Duration) int {
	s := int((d + time.Second - 1) / time.Second)
	return max(s, 1)
}

func writeJSON(w http.ResponseWriter, status int, body []byte) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	// body is JSON encoded by this package and served as application/json
	// with nosniff, so it is not interpreted as HTML.
	_, _ = w.Write(body) //nolint:gosec // G705: see above

}
