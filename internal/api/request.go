package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"reflect"
	"strconv"
	"strings"
	"time"

	"github.com/shAsh-cy/switchyard/internal/core"
)

var errUnauthorized = problem(http.StatusUnauthorized, CodeUnauthorized, "a valid sandbox API key is required")

// caller is an authenticated request's API key and sandbox.
type caller struct {
	key     KeyRecord
	sandbox Sandbox
}

// authenticate checks the Bearer API key and the per-key rate limit. A
// client address whose failed-authentication bucket is empty is refused
// with 429 before its key is checked; every failure takes a token.
func (s *Server) authenticate(r *http.Request) (caller, error) {
	addr := s.clientAddr(r)
	if ok, after := s.authFail.available(addr); !ok {
		return caller{}, retryLater(http.StatusTooManyRequests, CodeRateLimited,
			"too many failed authentications from this address", after)
	}
	c, err := s.checkKey(r)
	if errors.Is(err, errUnauthorized) {
		s.authFail.allow(addr)
	}
	if err != nil {
		return caller{}, err
	}
	if ok, after := s.perKey.allow(c.key.ID); !ok {
		return caller{}, retryLater(http.StatusTooManyRequests, CodeRateLimited, "too many requests for this API key", after)
	}
	return c, nil
}

// checkKey verifies the Bearer API key and its sandbox's expiry.
func (s *Server) checkKey(r *http.Request) (caller, error) {
	token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok {
		return caller{}, errUnauthorized
	}
	keyID, secret, ok := parseToken(token)
	if !ok {
		return caller{}, errUnauthorized
	}
	c, err := s.lookupKey(r, keyID)
	if err != nil {
		return caller{}, err
	}
	if !s.secrets.verify(c.key, secret) || !s.deps.Now().Before(c.sandbox.ExpiresAt) {
		return caller{}, errUnauthorized
	}
	return c, nil
}

// lookupKey returns the key record and sandbox of keyID. Both are
// immutable until the sandbox expires and is deleted, so they are cached;
// the caller checks the secret and the expiry on every request.
func (s *Server) lookupKey(r *http.Request, keyID string) (caller, error) {
	if c, ok := s.keys.get(keyID); ok {
		return c, nil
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
	c := caller{key: key, sandbox: sb}
	s.keys.put(keyID, c)
	return c, nil
}

// accountsOf returns the recorded accounts among ids, indexed like ids:
// found[i] reports whether out[i] holds the account ids[i]. An account
// never changes owner, so found accounts are cached, and those not cached
// are read with one repository call.
func (s *Server) accountsOf(ctx context.Context, ids []core.AccountID, out []Account, found []bool) error {
	var missing []core.AccountID
	for i, id := range ids {
		if out[i], found[i] = s.accounts.get(id); !found[i] {
			missing = append(missing, id)
		}
	}
	if len(missing) == 0 {
		return nil
	}
	ctx, cancel := s.storeCtx(ctx)
	defer cancel()
	got, err := s.deps.Accounts.Accounts(ctx, missing)
	if err != nil {
		return fmt.Errorf("api: accounts: %w", err)
	}
	for _, a := range got {
		s.accounts.put(a.ID, a)
		for i, id := range ids {
			if id == a.ID {
				out[i], found[i] = a, true
			}
		}
	}
	return nil
}

// account returns the account id, or ErrNotFound.
func (s *Server) account(ctx context.Context, id core.AccountID) (Account, error) {
	var out [1]Account
	var found [1]bool
	if err := s.accountsOf(ctx, []core.AccountID{id}, out[:], found[:]); err != nil {
		return Account{}, err
	}
	if !found[0] {
		return Account{}, ErrNotFound
	}
	return out[0], nil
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
	return problem(http.StatusBadRequest, CodeBadRequest, decodeDetail(err))
}

// decodeDetail describes a decoding error in terms of the JSON document
// only. The decoder's own messages name Go types and struct fields, which
// are internal.
func decodeDetail(err error) string {
	var typeErr *json.UnmarshalTypeError
	var syntaxErr *json.SyntaxError
	switch {
	case errors.As(err, &typeErr) && typeErr.Field != "":
		return fmt.Sprintf("field %q must be %s, not %s", typeErr.Field, jsonType(typeErr.Type), jsonValue(typeErr.Value))
	case errors.As(err, &typeErr):
		return "request body must be a JSON object"
	case errors.As(err, &syntaxErr):
		return fmt.Sprintf("request body is not valid JSON (error at byte %d)", syntaxErr.Offset)
	case errors.Is(err, io.EOF), errors.Is(err, io.ErrUnexpectedEOF):
		return "request body is empty or ends before the JSON object does"
	}
	if field, ok := strings.CutPrefix(err.Error(), "json: unknown field "); ok {
		return "unknown field " + field
	}
	return "request body is not valid JSON for this operation"
}

// jsonType names the JSON type that a Go destination type accepts.
func jsonType(t reflect.Type) string {
	if t == nil {
		return "a different JSON type"
	}
	k := t.Kind()
	switch {
	case k >= reflect.Int && k <= reflect.Uint64:
		return "an integer"
	case k == reflect.Float32 || k == reflect.Float64:
		return "a number"
	case k == reflect.String:
		return "a string"
	case k == reflect.Bool:
		return "true or false"
	case k == reflect.Slice || k == reflect.Array:
		return "an array"
	case k == reflect.Map || k == reflect.Struct:
		return "an object"
	default:
		return "a different JSON type"
	}
}

// jsonValue turns the decoder's description of the value it found, such as
// "string" or "number 1.5", into plain words.
func jsonValue(v string) string {
	kind, _, _ := strings.Cut(v, " ")
	switch kind {
	case "number", "string":
		return "a " + kind
	case "array", "object":
		return "an " + kind
	case "bool":
		return "true or false"
	default:
		return "another JSON type"
	}
}
