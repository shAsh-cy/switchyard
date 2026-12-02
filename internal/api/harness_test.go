package api_test

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/getkin/kin-openapi/openapi3"
	"github.com/getkin/kin-openapi/openapi3filter"
	"github.com/getkin/kin-openapi/routers"
	"github.com/getkin/kin-openapi/routers/legacy"

	"github.com/shAsh-cy/switchyard/internal/api"
	"github.com/shAsh-cy/switchyard/internal/api/memrepo"
	"github.com/shAsh-cy/switchyard/internal/api/repotest"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/runtime"
	"github.com/shAsh-cy/switchyard/internal/runtime/runtimetest"
)

const (
	specPath   = "../../api/openapi.yaml"
	baseURL    = "http://localhost:8080"
	testOrigin = "http://localhost:5173"
)

var testPepper = []byte("pepper for tests only, not a secret!")

var (
	specOnce   sync.Once
	specRouter routers.Router
	specErr    error
)

// contractRouter loads api/openapi.yaml once for every test.
func contractRouter(t *testing.T) routers.Router {
	t.Helper()
	specOnce.Do(func() {
		var doc *openapi3.T
		doc, specErr = openapi3.NewLoader().LoadFromFile(specPath)
		if specErr == nil {
			specRouter, specErr = legacy.NewRouter(doc)
		}
	})
	if specErr != nil {
		t.Fatalf("load spec: %v", specErr)
	}
	return specRouter
}

// clock is the API's wall clock in tests.
type clock struct {
	mu  sync.Mutex
	now time.Time
}

func (c *clock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *clock) advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
}

// protocol lets a test force overload.
type protocol struct {
	api.Protocol
	overloaded bool
	notReady   bool
}

func (p *protocol) Ready() bool { return !p.notReady && p.Protocol.Ready() }

func (p *protocol) Admit(m *core.Message) error {
	if p.overloaded {
		return errOverloaded
	}
	return p.Protocol.Admit(m)
}

// env is an API server on fake actors, memrepo, and a manual clock. Every
// response it returns has been validated against api/openapi.yaml.
type env struct {
	t        *testing.T
	srv      *api.Server
	handler  http.Handler
	repo     repotest.Repo
	clock    *clock
	protocol *protocol
	ip       string
	d        *runtimetest.Deployment
}

func newEnv(t *testing.T, cfg api.Config) *env {
	t.Helper()
	return newEnvWith(t, cfg, memrepo.New())
}

// newEnvWith is newEnv on the given repository.
func newEnvWith(t *testing.T, cfg api.Config, repo repotest.Repo) *env {
	t.Helper()
	return newEnvOn(t, cfg, repo, runtimetest.FakeRoles())
}

// newEnvOn is newEnv on the given repository and actors.
func newEnvOn(t *testing.T, cfg api.Config, repo repotest.Repo, roles runtime.Roles) *env {
	t.Helper()
	return newEnvStores(t, cfg, repo, roles, runtimetest.MemStores())
}

// newEnvStores is newEnvOn with the given actor storage.
func newEnvStores(t *testing.T, cfg api.Config, repo repotest.Repo, roles runtime.Roles, stores runtime.StoreFor) *env {
	t.Helper()
	proj := api.NewProjector(repo, nil, time.Second)
	d := runtimetest.DeployOn(t, roles, proj, stores)
	ctx, cancel := context.WithCancel(context.Background())
	go proj.Run(ctx)
	t.Cleanup(cancel)
	c := &clock{now: runtimetest.Start}
	p := &protocol{Protocol: d}
	if cfg.WebOrigin == "" {
		cfg.WebOrigin = testOrigin
	}
	srv, err := api.New(cfg, api.Deps{
		Protocol: p, Correlator: d.Client, Trails: d.Tracker, Scenarios: d.Scenarios,
		Sandboxes: repo, Keys: repo, Accounts: repo, Payments: repo, Idempotency: repo, Health: repo, Projection: proj,
		Pepper: testPepper, Random: rand.Reader, Now: c.Now,
	})
	if err != nil {
		t.Fatal(err)
	}
	return &env{t: t, srv: srv, handler: srv.Handler(), repo: repo, clock: c, protocol: p, ip: "192.0.2.1", d: d}
}

type request struct {
	method, path, body string
	header             map[string]string
}

// do serves r and validates the response against the spec.
func (e *env) do(r request) *httptest.ResponseRecorder {
	e.t.Helper()
	req := httptest.NewRequest(r.method, baseURL+r.path, strings.NewReader(r.body))
	req.RemoteAddr = e.ip + ":40000"
	if r.body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range r.header {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	e.handler.ServeHTTP(rec, req)
	e.validate(req, rec)
	return rec
}

func (e *env) validate(req *http.Request, rec *httptest.ResponseRecorder) {
	e.t.Helper()
	route, params, err := contractRouter(e.t).FindRoute(req)
	if err != nil {
		return // not an operation of the spec: nothing to validate against
	}
	in := &openapi3filter.ResponseValidationInput{
		RequestValidationInput: &openapi3filter.RequestValidationInput{Request: req, PathParams: params, Route: route,
			Options: &openapi3filter.Options{AuthenticationFunc: openapi3filter.NoopAuthenticationFunc}},
		Status:  rec.Code,
		Header:  rec.Header(),
		Body:    io.NopCloser(bytes.NewReader(rec.Body.Bytes())),
		Options: &openapi3filter.Options{IncludeResponseStatus: true, MultiError: true},
	}
	if err := openapi3filter.ValidateResponse(context.Background(), in); err != nil {
		e.t.Fatalf("%s %s -> %d violates the contract: %v\nbody: %s", req.Method, req.URL.Path, rec.Code, err, rec.Body)
	}
}

func decode[T any](t *testing.T, rec *httptest.ResponseRecorder) T {
	t.Helper()
	var v T
	if err := json.Unmarshal(rec.Body.Bytes(), &v); err != nil {
		t.Fatalf("decode %s: %v", rec.Body, err)
	}
	return v
}

func expect(t *testing.T, rec *httptest.ResponseRecorder, status int, code string) {
	t.Helper()
	if rec.Code != status {
		t.Fatalf("status = %d, want %d; body %s", rec.Code, status, rec.Body)
	}
	if code == "" {
		return
	}
	if ct := rec.Header().Get("Content-Type"); ct != "application/problem+json" {
		t.Fatalf("content type = %q", ct)
	}
	if got := decode[problemJSON](t, rec).Code; got != code {
		t.Fatalf("code = %q, want %q", got, code)
	}
}

type problemJSON struct {
	Code   string `json:"code"`
	Detail string `json:"detail"`
}

type accountSummary struct {
	ID        string `json:"id"`
	Bank      string `json:"bank"`
	Available int64  `json:"available"`
}

type sandboxCreated struct {
	SandboxID string           `json:"sandbox_id"`
	APIKey    string           `json:"api_key"`
	Accounts  []accountSummary `json:"accounts"`
}

type transition struct {
	State string `json:"state"`
	Cause string `json:"cause"`
}

type payment struct {
	ID          string       `json:"id"`
	Status      string       `json:"status"`
	Scenario    string       `json:"scenario"`
	Transitions []transition `json:"transitions"`
}

type entry struct {
	Seq          int64  `json:"seq"`
	Step         string `json:"step"`
	Amount       int64  `json:"amount"`
	BalanceAfter int64  `json:"balance_after"`
}

type account struct {
	Available  int64   `json:"available"`
	Held       int64   `json:"held"`
	Entries    []entry `json:"entries"`
	NextCursor string  `json:"next_cursor"`
}

func (e *env) sandbox() sandboxCreated {
	e.t.Helper()
	rec := e.do(request{method: http.MethodPost, path: "/v1/sandboxes"})
	expect(e.t, rec, http.StatusCreated, "")
	return decode[sandboxCreated](e.t, rec)
}

func bearer(key string) map[string]string { return map[string]string{"Authorization": "Bearer " + key} }

func (e *env) pay(key, idem, body string) *httptest.ResponseRecorder {
	e.t.Helper()
	h := bearer(key)
	h["Idempotency-Key"] = idem
	return e.do(request{method: http.MethodPost, path: "/v1/payments?wait=5s", body: body, header: h})
}

func payBody(payer, payee string, amount int64, scenario string) string {
	b, _ := json.Marshal(map[string]any{"payer": payer, "payee": payee, "amount": amount, "scenario": scenario})
	return string(b)
}

func (e *env) account(key, id, query string) account {
	e.t.Helper()
	rec := e.do(request{method: http.MethodGet, path: "/v1/accounts/" + id + query, header: bearer(key)})
	expect(e.t, rec, http.StatusOK, "")
	return decode[account](e.t, rec)
}
