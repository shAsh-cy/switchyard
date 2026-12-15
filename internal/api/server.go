package api

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"time"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/runtime"
)

// Protocol submits client requests to the actors.
type Protocol interface {
	// Admit returns runtime.ErrOverloaded when the receiver is saturated.
	Admit(m *core.Message) error
	// Ready reports whether every actor has recovered.
	Ready() bool
}

// Correlator tells a request what the protocol did with it.
type Correlator interface {
	WatchKey(key core.IdemKey, fp core.Fingerprint) (<-chan runtime.KeyEvent, func())
	WatchReply(id core.MsgID) (<-chan core.Message, func())
}

// Trails wakes long polls when a payment's audit trail changes.
type Trails interface {
	// Await returns the trail once the PSP holds a terminal status, or
	// when ctx ends.
	Await(ctx context.Context, txn core.TxnID) runtime.Trail
	// AwaitSettled returns the trail once the switch or the PSP holds a
	// terminal status (runtime.Trail.Settled), or when ctx ends.
	AwaitSettled(ctx context.Context, txn core.TxnID) runtime.Trail
}

// ScenarioRegistry registers scenario payees with the transport hook.
type ScenarioRegistry interface {
	Expect(key core.IdemKey, fp core.Fingerprint, sc runtime.Scenario) error
	Forget(key core.IdemKey, fp core.Fingerprint)
}

// Deps are the collaborators of the API, injected from cmd/.
type Deps struct {
	Protocol   Protocol
	Correlator Correlator
	Trails     Trails
	Scenarios  ScenarioRegistry
	Sandboxes  SandboxRepo
	Keys       KeyRepo
	Accounts   AccountRepo
	Payments   PaymentRepo
	Health     Pinger
	// Projection writes the read model, such as Projector: it applies
	// observations asynchronously, so a response that reports what the
	// protocol did waits for it first, and it stores each payment's row.
	Projection ReadModelWriter
	// Stages, if set, is asked for each payment's stage timings inside the
	// actors, and POST /v1/payments answers with a Server-Timing header
	// that breaks the request down by stage. Leave it nil in production:
	// the header tells clients how long internal steps take.
	Stages StageSource
	// Pepper keys every stored API key digest. At least MinPepperSize bytes.
	Pepper []byte
	// Random is the source of key secrets and identifiers (crypto/rand).
	Random io.Reader
	// Now is the wall clock.
	Now func() time.Time
	Log *slog.Logger
}

// Projection is an asynchronous writer of the read model, such as
// Projector.
type Projection interface {
	// Sync waits until everything observed before the call is in the read
	// model.
	Sync(ctx context.Context) error
}

// ReadModelWriter is the asynchronous writer of the read model that the
// API's requests use, such as Projector.
type ReadModelWriter interface {
	Projection
	// Store queues the row of payment p, which ChangePayment describes, in
	// order with the observations, and sends the result of its write on
	// done, which has room for one value.
	Store(p *Payment, done chan<- error)
}

// ErrDeps reports missing or invalid dependencies.
var ErrDeps = errors.New("api: invalid dependencies")

// Server implements the sandbox HTTP API.
type Server struct {
	cfg     Config
	deps    Deps
	secrets secrets
	create  *limiter
	perIP   *limiter
	perKey  *limiter
	// authFail counts failed authentications per client address.
	authFail *limiter
	pings    pingCache
	// keys caches API keys by key ID, accounts caches accounts, and
	// counts each sandbox's payments for its cap.
	keys     *lru[string, caller]
	accounts *lru[core.AccountID, Account]
	counts   *lru[core.TenantID, *paymentCount]
}

// New validates cfg and deps and returns a Server.
func New(cfg Config, deps Deps) (*Server, error) {
	cfg, err := cfg.withDefaults()
	if err != nil {
		return nil, err
	}
	if deps.Protocol == nil || deps.Correlator == nil || deps.Trails == nil || deps.Scenarios == nil ||
		deps.Sandboxes == nil || deps.Keys == nil || deps.Accounts == nil || deps.Payments == nil ||
		deps.Health == nil || deps.Projection == nil || deps.Random == nil || deps.Now == nil {
		return nil, fmt.Errorf("%w: a collaborator is missing", ErrDeps)
	}
	if len(deps.Pepper) < MinPepperSize {
		return nil, fmt.Errorf("%w: pepper shorter than %d bytes", ErrDeps, MinPepperSize)
	}
	if deps.Log == nil {
		deps.Log = slog.New(slog.DiscardHandler)
	}
	return &Server{
		cfg: cfg, deps: deps, secrets: newSecrets(deps.Pepper),
		create:   newLimiter(cfg.CreateRate, cfg.LimiterKeys, deps.Now),
		perIP:    newLimiter(cfg.IPRate, cfg.LimiterKeys, deps.Now),
		perKey:   newLimiter(cfg.KeyRate, cfg.LimiterKeys, deps.Now),
		authFail: newLimiter(cfg.AuthFailRate, cfg.LimiterKeys, deps.Now),
		keys:     newLRU[string, caller](cfg.CachedKeys),
		accounts: newLRU[core.AccountID, Account](cfg.CachedKeys * cfg.AccountsPerSandbox),
		counts:   newLRU[core.TenantID, *paymentCount](cfg.CachedKeys),
	}, nil
}

// handlerFunc is a handler that reports failure as an error: a *Problem is
// written as is, anything else as a logged 500.
type handlerFunc func(w http.ResponseWriter, r *http.Request) error

func (s *Server) adapt(h handlerFunc) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		err := h(w, r)
		if err == nil {
			return
		}
		var p *Problem
		if !errors.As(err, &p) {
			s.deps.Log.Error("request failed", "method", r.Method, "path", r.URL.Path, "err", err)
			p = problem(http.StatusInternalServerError, CodeInternal, "internal error")
		}
		writeProblem(w, p)
	})
}

// Handler returns the API's HTTP handler with every middleware applied.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.Handle("GET /healthz", s.adapt(s.healthz))
	mux.Handle("GET /readyz", s.adapt(s.readyz))
	mux.Handle("POST /v1/sandboxes", s.adapt(s.createSandbox))
	mux.Handle("POST /v1/payments", s.adapt(s.createPayment))
	mux.Handle("GET /v1/payments/{id}", s.adapt(s.getPayment))
	mux.Handle("GET /v1/accounts", s.adapt(s.listAccounts))
	mux.Handle("GET /v1/accounts/{id}", s.adapt(s.getAccount))
	for _, p := range []string{"/healthz", "/readyz", "/v1/sandboxes", "/v1/payments", "/v1/payments/{id}", "/v1/accounts",
		"/v1/accounts/{id}"} {
		mux.Handle(p, s.adapt(methodNotAllowed))
	}
	mux.Handle("/", s.adapt(notFound))
	return s.securityHeaders(s.cors(s.limitIP(mux)))
}

func methodNotAllowed(http.ResponseWriter, *http.Request) error {
	return problem(http.StatusMethodNotAllowed, CodeBadRequest, "method not allowed")
}

func notFound(http.ResponseWriter, *http.Request) error {
	return problem(http.StatusNotFound, CodeNotFound, "no such resource")
}

// storeCtx bounds one repository call.
func (s *Server) storeCtx(ctx context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(ctx, s.cfg.StoreTimeout)
}

// catchUp waits, at most StoreTimeout, until the read model holds
// everything observed so far. A read model that cannot catch up only makes
// the answer less current, so the failure is logged and the caller goes
// on.
func (s *Server) catchUp(ctx context.Context) {
	ctx, cancel := s.storeCtx(ctx)
	defer cancel()
	if err := s.deps.Projection.Sync(ctx); err != nil {
		s.deps.Log.Warn("read model is behind", "err", err)
	}
}

// syncReadModel waits, at most StoreTimeout, until the read model holds
// everything observed so far: what the protocol has told this request
// becomes visible to the client's next read.
func (s *Server) syncReadModel(ctx context.Context) error {
	ctx, cancel := s.storeCtx(ctx)
	defer cancel()
	if err := s.deps.Projection.Sync(ctx); err != nil {
		s.deps.Log.Warn("read model is behind", "err", err)
		return retryLater(http.StatusServiceUnavailable, CodeUnavailable, "the read model is behind; retry shortly", time.Second)
	}
	return nil
}
