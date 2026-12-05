package apitest

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const spec = "../../../api/openapi.yaml"

func TestLoadContractReportsAMissingFile(t *testing.T) {
	_, err := LoadContract(filepath.Join(t.TempDir(), "missing.yaml"))
	if err == nil || !strings.Contains(err.Error(), "apitest: load") {
		t.Fatalf("LoadContract of a missing file = %v, want a load error", err)
	}
}

func TestLoadContractReportsAnUnroutableDocument(t *testing.T) {
	path := filepath.Join(t.TempDir(), "bad.yaml")
	// A server URL with an unclosed variable brace loads but cannot be routed.
	doc := "openapi: 3.0.3\ninfo: {title: t, version: '1'}\nservers: [{url: 'http://{host'}]\npaths: {}\n"
	if err := os.WriteFile(path, []byte(doc), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := LoadContract(path); err == nil {
		t.Fatal("LoadContract of an unroutable document returned no error")
	}
}

func TestCheckSkipsARequestOutsideTheContract(t *testing.T) {
	c, err := LoadContract(spec)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodGet, "/no/such/operation", nil)
	rec := httptest.NewRecorder()
	rec.WriteHeader(http.StatusTeapot)
	if err := c.Check(req, rec); err != nil {
		t.Fatalf("Check of a request outside the contract = %v, want nil", err)
	}
}

func TestCheckValidatesAResponseOfTheContract(t *testing.T) {
	c, err := LoadContract(spec)
	if err != nil {
		t.Fatal(err)
	}
	reply := func(body string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		rec.Header().Set("Content-Type", "application/json")
		rec.WriteHeader(http.StatusOK)
		_, _ = rec.WriteString(body) // a ResponseRecorder write cannot fail
		return rec
	}
	req := httptest.NewRequest(http.MethodGet, "http://localhost:8080/healthz", nil)
	if err := c.Check(req, reply(`{"status":"ok"}`)); err != nil {
		t.Fatalf("Check of a conforming reply = %v, want nil", err)
	}
	err = c.Check(req, reply(`{"status":"sleepy"}`))
	if err == nil || !strings.Contains(err.Error(), "violates the contract") {
		t.Fatalf("Check of a reply outside the enum = %v, want a contract violation", err)
	}
}
