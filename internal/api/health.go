package api

import (
	"context"
	"net/http"
	"sync"
	"time"
)

var (
	healthOK = []byte(`{"status":"ok"}` + "\n")
	notReady = problem(http.StatusServiceUnavailable, CodeUnavailable, "not ready")
)

// healthz handles GET /healthz: the process is running.
func (s *Server) healthz(w http.ResponseWriter, _ *http.Request) error {
	writeJSON(w, http.StatusOK, healthOK)
	return nil
}

// pingCacheTTL is how long /readyz reuses a database ping's result, so
// that requests to it, which skip the per-address rate limit, reach the
// database at most once per interval.
const pingCacheTTL = time.Second

// pingCache remembers the last database ping. The mutex is held during a
// ping, so concurrent probes wait for one ping instead of sending many.
type pingCache struct {
	mu   sync.Mutex
	at   time.Time
	err  error
	done bool
}

// readyz handles GET /readyz: the database answers and every actor has
// recovered.
func (s *Server) readyz(w http.ResponseWriter, r *http.Request) error {
	if !s.deps.Protocol.Ready() {
		return notReady
	}
	if err := s.ping(r.Context()); err != nil {
		s.deps.Log.Warn("readiness: database unreachable", "err", err)
		return notReady
	}
	writeJSON(w, http.StatusOK, healthOK)
	return nil
}

// ping pings the database unless a ping finished within pingCacheTTL, and
// returns that ping's result.
func (s *Server) ping(ctx context.Context) error {
	c := &s.pings
	c.mu.Lock()
	defer c.mu.Unlock()
	now := s.deps.Now()
	if c.done && !now.Before(c.at) && now.Sub(c.at) < pingCacheTTL {
		return c.err
	}
	ctx, cancel := s.storeCtx(context.WithoutCancel(ctx))
	defer cancel()
	c.err = s.deps.Health.Ping(ctx)
	c.at, c.done = s.deps.Now(), true
	return c.err
}

// Cleanup deletes every expired sandbox with its key, accounts, payments,
// and their read-model rows, and returns how many it deleted. The API
// keeps no idempotency records (ADR 0019). The banks keep the expired
// accounts' ledgers; nothing can reach them without a key.
func (s *Server) Cleanup(ctx context.Context) (int, error) {
	ctx, cancel := s.storeCtx(ctx)
	defer cancel()
	return s.deps.Sandboxes.DeleteExpired(ctx, s.deps.Now())
}

// RunCleanup runs Cleanup every Config.CleanupInterval until ctx ends.
func (s *Server) RunCleanup(ctx context.Context) {
	t := time.NewTicker(s.cfg.CleanupInterval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			s.cleanupOnce(ctx)
		}
	}
}

func (s *Server) cleanupOnce(ctx context.Context) {
	n, err := s.Cleanup(ctx)
	if err != nil {
		s.deps.Log.Error("sandbox cleanup failed", "err", err)
		return
	}
	if n > 0 {
		s.deps.Log.Info("expired sandboxes deleted", "count", n)
	}
}
