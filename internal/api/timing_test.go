package api_test

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/shAsh-cy/switchyard/internal/api"
	"github.com/shAsh-cy/switchyard/internal/api/memrepo"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/runtime"
	"github.com/shAsh-cy/switchyard/internal/runtime/runtimetest"
)

// fixedStages reports the same actor stages for every payment.
type fixedStages struct{}

func (fixedStages) Take(core.TxnID) (runtime.Stages, bool) {
	st := runtime.Stages{Each: []time.Duration{4 * time.Millisecond, 3500 * time.Microsecond}, SwitchCommitted: time.Now()}
	st.Commit[runtime.RoleSwitch] = 7500 * time.Microsecond
	return st, true
}

func TestServerTimingBreaksDownPayments(t *testing.T) {
	e := newEnvStores(t, api.Config{}, memrepo.New(), runtimetest.FakeRoles(), runtimetest.MemStores(),
		func(d *api.Deps) { d.Stages = fixedStages{} })
	sb := e.sandbox()
	body := payBody(sb.Accounts[0].ID, sb.Accounts[2].ID, 5, "none")
	rec := e.pay(sb.APIKey, "t1", body)
	expect(t, rec, http.StatusOK, "")
	h := rec.Header().Get("Server-Timing")
	for _, want := range []string{"auth;dur=", "idem-begin;dur=", "submit;dur=", "outcome;dur=", "idem-complete;dur=",
		"switch-commit;dur=7.500", "terminal-to-response;dur=", "commits;desc=2", `commit-each;desc="4.000 3.500"`, "total;dur="} {
		if !strings.Contains(h, want) {
			t.Errorf("Server-Timing lacks %q: %s", want, h)
		}
	}
	if rec := e.pay(sb.APIKey, "t1", body); rec.Header().Get("Server-Timing") != "" {
		t.Error("a replayed response has a Server-Timing header")
	}
}

func TestNoServerTimingByDefault(t *testing.T) {
	e := newEnv(t, api.Config{})
	sb := e.sandbox()
	rec := e.pay(sb.APIKey, "t1", payBody(sb.Accounts[0].ID, sb.Accounts[2].ID, 5, "none"))
	expect(t, rec, http.StatusOK, "")
	if h := rec.Header().Get("Server-Timing"); h != "" {
		t.Fatalf("Server-Timing = %q", h)
	}
}
