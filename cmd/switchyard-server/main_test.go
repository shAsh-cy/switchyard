package main

import (
	"bytes"
	"context"
	"debug/buildinfo"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/ledger"
	"github.com/shAsh-cy/switchyard/internal/core/mutation"
	"github.com/shAsh-cy/switchyard/internal/runtime/runtimetest"
)

var (
	hexPepper = hex.EncodeToString(bytes.Repeat([]byte{0xab}, 32))
	hexLink   = hex.EncodeToString(bytes.Repeat([]byte{0xcd}, 32))
)

func env(vars map[string]string) func(string) string {
	return func(k string) string { return vars[k] }
}

func TestConfigRequiresSecrets(t *testing.T) {
	cases := map[string]map[string]string{
		"no pepper":   {envLinkKey: hexLink},
		"no link key": {envPepper: hexPepper},
		"short":       {envPepper: "abcd", envLinkKey: hexLink},
		"not hex":     {envPepper: strings.Repeat("zz", 32), envLinkKey: hexLink},
	}
	for name, vars := range cases {
		if _, err := loadConfig(env(vars), requireSecrets); err == nil {
			t.Errorf("%s: started without valid secrets", name)
		}
	}
	cfg, err := loadConfig(env(map[string]string{envPepper: hexPepper, envLinkKey: hexLink}), requireSecrets)
	if err != nil || cfg.Addr != defaultAddr || cfg.Dev || len(cfg.Pepper) != 32 {
		t.Fatalf("cfg = %+v, %v", cfg.Addr, err)
	}
}

func TestConfigTrustedProxyHops(t *testing.T) {
	for v, want := range map[string]int{"": 0, "0": 0, "1": 1, " 2 ": 2} {
		cfg, err := loadConfig(env(map[string]string{envProxyHops: v}), generateSecrets)
		if err != nil || cfg.ProxyHops != want {
			t.Errorf("%s=%q: hops %d, err %v, want %d", envProxyHops, v, cfg.ProxyHops, err, want)
		}
	}
	for _, v := range []string{"-1", "x", "5"} {
		if _, err := loadConfig(env(map[string]string{envProxyHops: v}), generateSecrets); err == nil {
			t.Errorf("%s=%q accepted", envProxyHops, v)
		}
	}
}

func TestConfigDevGeneratesMissingSecrets(t *testing.T) {
	cfg, err := loadConfig(env(nil), generateSecrets)
	if err != nil || !cfg.Dev || len(cfg.Pepper) < 32 || len(cfg.LinkKey) < 32 {
		t.Fatalf("dev config: %v", err)
	}
	other, _ := loadConfig(env(nil), generateSecrets)
	if bytes.Equal(cfg.Pepper, other.Pepper) {
		t.Fatal("dev secrets repeat")
	}
}

func TestRunRejectsUnknownCommand(t *testing.T) {
	var out bytes.Buffer
	if mutation.Enabled {
		// A test binary built with the mutation tag must refuse everything.
		if code := run([]string{"serve", "-dev"}, env(nil), &out, &out); code != exitError {
			t.Fatalf("mutation build exit = %d", code)
		}
		return
	}
	if code := run([]string{"explode"}, env(nil), &out, &out); code != exitUsage {
		t.Fatalf("exit = %d", code)
	}
	if code := run(nil, env(nil), &out, &out); code != exitError {
		t.Fatalf("serve without secrets exit = %d", code)
	}
}

func TestBadDatabaseURL(t *testing.T) {
	if _, err := openActorStorage(context.Background(), config{DatabaseURL: "postgres://%zz"}); err == nil {
		t.Fatal("bad database URL accepted")
	}
}

func TestAudit(t *testing.T) {
	var out bytes.Buffer
	if err := audit(context.Background(), env(nil), &out); !errors.Is(err, errAuditNeedsDatabase) {
		t.Fatalf("audit without database: %v", err)
	}
	stores, err := openActorStorage(context.Background(), config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := auditBanks(stores, ledger.VerifyJournal, &out); err != nil || strings.Count(out.String(), ": ok") != sandboxBanks {
		t.Fatalf("audit = %v, %q", err, out.String())
	}
	out.Reset()
	broken := func(core.Storage) error { return errors.New("hash chain broken at record 3") }
	if err := auditBanks(stores, broken, &out); !errors.Is(err, errAuditFailed) || !strings.Contains(out.String(), "bank1: FAIL") {
		t.Fatalf("audit = %v, %q", err, out.String())
	}
}

// TestAppEndToEnd composes the server as serve does, with the fake actors
// in place of internal/core, and makes a payment through the HTTP handler.
func TestAppEndToEnd(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cfg := config{Pepper: bytes.Repeat([]byte{1}, 32), LinkKey: bytes.Repeat([]byte{2}, 32)}
	a, err := newApp(ctx, cfg, runtimetest.FakeRoles(), slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatal(err)
	}
	a.start(ctx)
	defer func() { cancel(); a.wait(); a.close() }()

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
	rec = serveReq(a, http.MethodPost, "/v1/payments", body,
		map[string]string{"Authorization": "Bearer " + sb.APIKey, "Idempotency-Key": "e2e-1"})
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"status":"COMPLETED"`) {
		t.Fatalf("payment: %d %s", rec.Code, rec.Body)
	}
	if rec := serveReq(a, http.MethodGet, "/readyz", "", nil); rec.Code != http.StatusOK {
		t.Fatalf("readyz = %d", rec.Code)
	}
}

func serveReq(a *app, method, path, body string, h map[string]string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	for k, v := range h {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	a.handler.ServeHTTP(rec, req)
	return rec
}

// TestServerBinaryHasNoMutations builds the server binary the way a
// deployment does and checks that it was built without the mutation tag,
// so mutation.Enabled is false in it.
func TestServerBinaryHasNoMutations(t *testing.T) {
	if testing.Short() {
		t.Skip("builds the binary")
	}
	bin := filepath.Join(t.TempDir(), "switchyard-server")
	// go test puts its own GOROOT/bin first on PATH.
	gobin, err := exec.LookPath("go")
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(gobin, "build", "-o", bin, ".")
	cmd.Stderr = io.Discard
	if out, err := cmd.Output(); err != nil {
		t.Fatalf("go build: %v %s", err, out)
	}
	info, err := buildinfo.ReadFile(bin)
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range info.Settings {
		if s.Key == "-tags" && strings.Contains(s.Value, "mutation") {
			t.Fatalf("server binary built with tags %q", s.Value)
		}
	}
	var stderr bytes.Buffer
	run := exec.Command(bin, "audit")
	run.Stderr = &stderr
	_ = run.Run()
	if strings.Contains(stderr.String(), "mutation tag") {
		t.Fatal("server binary reports mutations compiled in")
	}
}
