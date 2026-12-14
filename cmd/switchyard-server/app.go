package main

import (
	"context"
	"crypto/rand"
	"fmt"
	"log/slog"
	"net/http"
	"sync"
	"time"

	"github.com/shAsh-cy/switchyard/internal/api"
	"github.com/shAsh-cy/switchyard/internal/api/pgrepo"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/bank"
	"github.com/shAsh-cy/switchyard/internal/core/psp"
	"github.com/shAsh-cy/switchyard/internal/core/switching"
	"github.com/shAsh-cy/switchyard/internal/runtime"
)

// Composition limits of the server.
const (
	sandboxBanks     = 3
	trailLimit       = 100_000
	scenarioLimit    = 10_000
	epochRetry       = time.Second
	statementTimeout = 5 * time.Second
)

// coreRoles are the protocol actors of internal/core.
func coreRoles() runtime.Roles {
	return runtime.Roles{PSP: psp.Factory, Switch: switching.Factory, Bank: bank.Factory}
}

// app is the composed server: actors under the runtime, behind the API.
type app struct {
	log       *slog.Logger
	sandbox   *runtime.Sandbox
	projector *api.Projector
	api       *api.Server
	handler   http.Handler
	closers   []func()
	// tasks counts the read-model writer and the expiry cleanup, which use
	// the database until they return.
	tasks sync.WaitGroup
}

// newApp composes the server. ctx bounds the runtime's background work
// (epoch allocation); the actors start with start.
func newApp(ctx context.Context, cfg config, roles runtime.Roles, log *slog.Logger) (*app, error) {
	a := &app{log: log}
	if err := migrateSchema(ctx, cfg); err != nil {
		return nil, err
	}
	repo, closeRepo, err := openRepository(ctx, cfg, pgrepo.Options{StatementTimeout: statementTimeout})
	if err != nil {
		return nil, err
	}
	a.closers = append(a.closers, closeRepo)
	stores, err := openActorStorage(ctx, cfg)
	if err != nil {
		a.close()
		return nil, err
	}
	a.closers = append(a.closers, stores.close)
	if err := a.compose(ctx, cfg, roles, repo, stores); err != nil {
		a.close()
		return nil, err
	}
	return a, nil
}

func (a *app) compose(ctx context.Context, cfg config, roles runtime.Roles, repo repository, stores actorStorage) error {
	auth, err := runtime.NewLinkAuth(cfg.LinkKey)
	if err != nil {
		return fmt.Errorf("link key: %w", err)
	}
	ids, err := runtime.NewIDs(ctx, repo, epochRetry)
	if err != nil {
		return err
	}
	a.projector = api.NewProjector(repo, a.log, statementTimeout)
	// One steady clock for the actors and the API, so a payment's created_at and its transitions share a base that a
	// step of the system's wall clock does not move.
	clock := runtime.NewSteadyTime()
	// Each actor that recovers first brings the read model up to date with its storage (ADR 0021).
	deps := runtime.Deps{Time: clock, Rand: runtime.CryptoRand{}, IDs: ids, Auth: auth,
		Sink: a.projector, Log: a.log, Recovery: api.NewReconciler(repo, a.projector, clock.Now, statementTimeout)}
	var stages api.StageSource
	if cfg.StageTiming {
		deps.Timings = runtime.NewTimings(trailLimit)
		stages = deps.Timings
	}
	protocol := core.DefaultConfig()
	protocol.Retention = core.Duration(cfg.Retention)
	rcfg := runtime.Config{Protocol: protocol, Banks: sandboxBanks}
	a.sandbox, err = runtime.NewSandbox(rcfg, deps, roles, stores.storeFor,
		runtime.SandboxLimits{Trails: trailLimit, Scenarios: scenarioLimit})
	if err != nil {
		return err
	}
	restored, err := api.RestoreScenarios(ctx, repo, a.sandbox.Scenarios, scenarioLimit)
	if err != nil {
		return err
	}
	a.log.Info("restored scenarios of payments in flight", "payments", restored)
	a.api, err = api.New(api.Config{WebOrigin: cfg.WebOrigin, TrustedProxyHops: cfg.ProxyHops}, api.Deps{
		Protocol: a.sandbox, Correlator: a.sandbox.Client, Trails: a.sandbox.Tracker, Scenarios: a.sandbox.Scenarios,
		Sandboxes: repo, Keys: repo, Accounts: repo, Payments: repo, Health: repo, Projection: a.projector,
		Stages: stages, Pepper: cfg.Pepper, Random: rand.Reader, Now: clock.Now, Log: a.log,
	})
	if err != nil {
		return err
	}
	a.handler = a.api.Handler()
	return nil
}

// start launches the read-model writer, the actors, and the expiry
// cleanup task until ctx ends.
func (a *app) start(ctx context.Context) {
	a.tasks.Go(func() { a.projector.Run(ctx) })
	a.sandbox.Start(ctx)
	a.tasks.Go(func() { a.api.RunCleanup(ctx) })
}

// wait blocks until every actor goroutine, the read-model writer, and the
// cleanup task have stopped, so that close does not pull the pool from
// under a write.
func (a *app) wait() {
	a.sandbox.Wait()
	a.tasks.Wait()
}

func (a *app) close() {
	for i := len(a.closers) - 1; i >= 0; i-- {
		a.closers[i]()
	}
}

// httpServer returns the HTTP server with timeouts that fit the API's
// longest wait.
func httpServer(addr string, h http.Handler) *http.Server {
	const (
		readHeaderTimeout = 5 * time.Second
		readTimeout       = 10 * time.Second
		idleTimeout       = 60 * time.Second
		maxHeaderBytes    = 16 << 10
	)
	return &http.Server{
		Addr:              addr,
		Handler:           h,
		ReadHeaderTimeout: readHeaderTimeout,
		ReadTimeout:       readTimeout,
		WriteTimeout:      api.Config{}.WriteTimeout(),
		IdleTimeout:       idleTimeout,
		MaxHeaderBytes:    maxHeaderBytes,
	}
}
