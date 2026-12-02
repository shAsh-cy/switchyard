//go:build pg

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"
)

// TestServerOnPostgreSQL serves a payment on the internal/core actors with
// pgstore and pgrepo, restarts the server on the same database, reads the
// payment back once the actors have recovered, and audits the banks'
// journals. Run it with scripts/with-postgres.sh and the pg build tag.
func TestServerOnPostgreSQL(t *testing.T) {
	url := os.Getenv("SWITCHYARD_TEST_DATABASE_URL")
	if url == "" {
		t.Fatal("SWITCHYARD_TEST_DATABASE_URL is not set; run under scripts/with-postgres.sh")
	}
	cfg := config{DatabaseURL: url, Pepper: bytes.Repeat([]byte{1}, 32), LinkKey: bytes.Repeat([]byte{2}, 32)}

	var paymentID, apiKey string
	withApp(t, cfg, func(a *app) {
		apiKey, paymentID = payOnce(t, a)
	})
	withApp(t, cfg, func(a *app) {
		awaitReady(t, a)
		rec := serveReq(a, http.MethodGet, "/v1/payments/"+paymentID, "", map[string]string{"Authorization": "Bearer " + apiKey})
		if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"status":"COMPLETED"`) {
			t.Fatalf("payment after restart: %d %s", rec.Code, rec.Body)
		}
	})

	var out bytes.Buffer
	getenv := func(k string) string { return map[string]string{envDatabaseURL: url}[k] }
	if err := audit(context.Background(), getenv, &out); err != nil || strings.Count(out.String(), ": ok") != sandboxBanks {
		t.Fatalf("audit = %v, %q", err, out.String())
	}
}

// withApp runs f against a started server on the core actors and stops it.
func withApp(t *testing.T, cfg config, f func(a *app)) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	a, err := newApp(ctx, cfg, coreRoles(), slog.New(slog.DiscardHandler))
	if err != nil {
		cancel()
		t.Fatal(err)
	}
	a.start(ctx)
	defer func() { cancel(); a.wait(); a.close() }()
	f(a)
}

// readyTimeout bounds the wait for the actors to recover.
const readyTimeout = 10 * time.Second

// awaitReady polls readyz until the recovered actors are ready.
func awaitReady(t *testing.T, a *app) {
	t.Helper()
	const poll = 10 * time.Millisecond
	deadline := time.Now().Add(readyTimeout)
	for serveReq(a, http.MethodGet, "/readyz", "", nil).Code != http.StatusOK {
		if time.Now().After(deadline) {
			t.Fatal("server not ready")
		}
		time.Sleep(poll)
	}
}

// payOnce creates a sandbox and a payment that completes, and returns the
// API key and the payment ID.
func payOnce(t *testing.T, a *app) (key, id string) {
	t.Helper()
	awaitReady(t, a)
	rec := serveReq(a, http.MethodPost, "/v1/sandboxes", "", nil)
	if rec.Code != http.StatusCreated {
		t.Fatalf("create sandbox: %d %s", rec.Code, rec.Body)
	}
	var sb struct {
		APIKey   string `json:"api_key"`
		Accounts []struct {
			ID string `json:"id"`
		} `json:"accounts"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &sb); err != nil {
		t.Fatal(err)
	}
	body := `{"payer":"` + sb.Accounts[0].ID + `","payee":"` + sb.Accounts[5].ID + `","amount":12345}`
	rec = serveReq(a, http.MethodPost, "/v1/payments?wait=10", body,
		map[string]string{"Authorization": "Bearer " + sb.APIKey, "Idempotency-Key": "pg-1"})
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"status":"COMPLETED"`) {
		t.Fatalf("payment: %d %s", rec.Code, rec.Body)
	}
	var p struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &p); err != nil {
		t.Fatal(err)
	}
	return sb.APIKey, p.ID
}
