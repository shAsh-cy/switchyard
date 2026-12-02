package api

import (
	"context"
	"net/http"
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

// readyz handles GET /readyz: the database answers and every actor has
// recovered.
func (s *Server) readyz(w http.ResponseWriter, r *http.Request) error {
	if !s.deps.Protocol.Ready() {
		return notReady
	}
	ctx, cancel := s.storeCtx(r.Context())
	defer cancel()
	if err := s.deps.Health.Ping(ctx); err != nil {
		s.deps.Log.Warn("readiness: database unreachable", "err", err)
		return notReady
	}
	writeJSON(w, http.StatusOK, healthOK)
	return nil
}

// Cleanup deletes every expired sandbox with its key, accounts, payments,
// and idempotency records, and returns how many it deleted. The banks keep
// the expired accounts' ledgers; nothing can reach them without a key.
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
