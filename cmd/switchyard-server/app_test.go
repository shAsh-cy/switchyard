package main

import (
	"net/http"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/api"
)

// TestHTTPServerBoundsEveryPhase checks that the server limits how long a
// client may take over each part of a request and how large its headers
// may be, so a slow or oversized client holds a connection only briefly.
// Request bodies are capped by the API (api.Config.MaxBodyBytes, the
// "huge body" case of TestPaymentValidation in internal/api).
func TestHTTPServerBoundsEveryPhase(t *testing.T) {
	s := httpServer(":0", http.NotFoundHandler())
	for name, d := range map[string]int64{
		"ReadHeaderTimeout": int64(s.ReadHeaderTimeout),
		"ReadTimeout":       int64(s.ReadTimeout),
		"WriteTimeout":      int64(s.WriteTimeout),
		"IdleTimeout":       int64(s.IdleTimeout),
		"MaxHeaderBytes":    int64(s.MaxHeaderBytes),
	} {
		if d <= 0 {
			t.Errorf("%s is %d, want a bound", name, d)
		}
	}
	if s.ReadHeaderTimeout > s.ReadTimeout {
		t.Errorf("ReadHeaderTimeout %v exceeds ReadTimeout %v", s.ReadHeaderTimeout, s.ReadTimeout)
	}
	if s.WriteTimeout != (api.Config{}).WriteTimeout() {
		t.Errorf("WriteTimeout %v, want the API's %v", s.WriteTimeout, api.Config{}.WriteTimeout())
	}
	if s.MaxHeaderBytes >= http.DefaultMaxHeaderBytes {
		t.Errorf("MaxHeaderBytes %d is not below the default %d", s.MaxHeaderBytes, http.DefaultMaxHeaderBytes)
	}
}
