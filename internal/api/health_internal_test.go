package api

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/shAsh-cy/switchyard/internal/core"
)

type countingPinger struct {
	calls int
	err   error
}

func (p *countingPinger) Ping(context.Context) error {
	p.calls++
	return p.err
}

type readyProtocol struct{}

func (readyProtocol) Admit(*core.Message) error { return nil }
func (readyProtocol) Ready() bool               { return true }

// TestReadyzPingsAtMostOncePerSecond checks that /readyz, which is exempt
// from the per-address rate limit, reuses a ping's result, success or
// failure, for pingCacheTTL.
func TestReadyzPingsAtMostOncePerSecond(t *testing.T) {
	now := time.Unix(0, 0)
	db := &countingPinger{}
	s := &Server{cfg: Config{StoreTimeout: time.Second}, deps: Deps{Protocol: readyProtocol{}, Health: db,
		Now: func() time.Time { return now }, Log: slog.New(slog.DiscardHandler)}}
	probe := func() int {
		rec := httptest.NewRecorder()
		err := s.readyz(rec, httptest.NewRequest(http.MethodGet, "/readyz", nil))
		var p *Problem
		if errors.As(err, &p) {
			return p.Status
		}
		return rec.Code
	}
	for range 100 {
		if code := probe(); code != http.StatusOK {
			t.Fatalf("readyz = %d", code)
		}
	}
	if db.calls != 1 {
		t.Fatalf("100 probes within a second pinged %d times, want 1", db.calls)
	}
	db.err = errors.New("connection refused")
	now = now.Add(pingCacheTTL)
	if code := probe(); code != http.StatusServiceUnavailable || db.calls != 2 {
		t.Fatalf("after the TTL: readyz = %d with %d pings", code, db.calls)
	}
	if code := probe(); code != http.StatusServiceUnavailable || db.calls != 2 {
		t.Fatalf("a failed ping was not reused: readyz = %d with %d pings", code, db.calls)
	}
}
