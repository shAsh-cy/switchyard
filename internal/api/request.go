package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"
)

var errUnauthorized = problem(http.StatusUnauthorized, CodeUnauthorized, "a valid sandbox API key is required")

// caller is an authenticated request's API key and sandbox.
type caller struct {
	key     KeyRecord
	sandbox Sandbox
}

// authenticate checks the Bearer API key and the per-key rate limit.
func (s *Server) authenticate(r *http.Request) (caller, error) {
	token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok {
		return caller{}, errUnauthorized
	}
	keyID, secret, ok := parseToken(token)
	if !ok {
		return caller{}, errUnauthorized
	}
	ctx, cancel := s.storeCtx(r.Context())
	defer cancel()
	key, sb, err := s.deps.Keys.LookupKey(ctx, keyID)
	if errors.Is(err, ErrNotFound) {
		return caller{}, errUnauthorized
	}
	if err != nil {
		return caller{}, fmt.Errorf("api: lookup key: %w", err)
	}
	if !s.secrets.verify(key, secret) || !s.deps.Now().Before(sb.ExpiresAt) {
		return caller{}, errUnauthorized
	}
	if ok, after := s.perKey.allow(key.ID); !ok {
		return caller{}, retryLater(http.StatusTooManyRequests, CodeRateLimited, "too many requests for this API key", after)
	}
	return caller{key: key, sandbox: sb}, nil
}

// parseWait reads the wait query parameter: 0 to 10 seconds, with an
// optional "s" suffix (api/openapi.yaml Wait).
func (s *Server) parseWait(r *http.Request, def time.Duration) (time.Duration, error) {
	v := r.URL.Query().Get("wait")
	if v == "" {
		return def, nil
	}
	digits := strings.TrimSuffix(v, "s")
	n, err := strconv.Atoi(digits)
	if err != nil || n < 0 || strconv.Itoa(n) != digits || time.Duration(n)*time.Second > s.cfg.MaxWait {
		return 0, problem(http.StatusBadRequest, CodeValidationFailed,
			fmt.Sprintf("wait must be 0 to %d seconds, for example 5s", int(s.cfg.MaxWait/time.Second)))
	}
	return time.Duration(n) * time.Second, nil
}

// decodeJSON decodes exactly one JSON object into dst, rejecting unknown
// fields, trailing data, and bodies over the size cap.
func (s *Server) decodeJSON(w http.ResponseWriter, r *http.Request, dst any) error {
	body := http.MaxBytesReader(w, r.Body, s.cfg.MaxBodyBytes)
	dec := json.NewDecoder(body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		return decodeProblem(err)
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			return decodeProblem(err)
		}
		return problem(http.StatusBadRequest, CodeBadRequest, "request body must be a single JSON object")
	}
	return nil
}

func decodeProblem(err error) *Problem {
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		return problem(http.StatusRequestEntityTooLarge, CodePayloadTooLarge,
			fmt.Sprintf("request body exceeds %d bytes", tooLarge.Limit))
	}
	return problem(http.StatusBadRequest, CodeBadRequest, "request body is not valid JSON for this operation: "+err.Error())
}
