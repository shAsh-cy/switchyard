package api_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/shAsh-cy/switchyard/internal/api"
	"github.com/shAsh-cy/switchyard/internal/api/memrepo"
	"github.com/shAsh-cy/switchyard/internal/api/repotest"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/runtime"
	"github.com/shAsh-cy/switchyard/internal/runtime/runtimetest"
)

// unlimited lifts the rate limits and the payment cap, so a benchmark
// measures the request path rather than its refusals.
var unlimited = api.Config{
	IPRate: api.Rate{PerSecond: 1e9, Burst: 1 << 30}, KeyRate: api.Rate{PerSecond: 1e9, Burst: 1 << 30},
	PaymentsPerSandbox: 1 << 30,
}

// benchPayments makes payments one at a time through the HTTP handler of
// an API on repo and the fake actors, which settle a payment without
// timers. Responses are not checked against the contract, so the time is
// the server's alone.
func benchPayments(b *testing.B, repo repotest.Repo) {
	e := newEnvWith(b, unlimited, repo)
	sb := e.sandbox()
	body := payBody(sb.Accounts[0].ID, sb.Accounts[2].ID, 1, "none")
	b.ReportAllocs()
	n := 0
	for b.Loop() {
		n++
		req := httptest.NewRequest(http.MethodPost, baseURL+"/v1/payments?wait=5", strings.NewReader(body))
		req.RemoteAddr = e.ip + ":40000"
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+sb.APIKey)
		req.Header.Set("Idempotency-Key", "bench-"+strconv.Itoa(n))
		rec := httptest.NewRecorder()
		e.handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"COMPLETED"`) {
			b.Fatalf("payment %d: %d %s", n, rec.Code, rec.Body)
		}
	}
}

// BenchmarkCreatePayment measures POST /v1/payments on memrepo.
func BenchmarkCreatePayment(b *testing.B) { benchPayments(b, memrepo.New()) }

// BenchmarkProjectorApply measures the read model's projection of one
// payment's observations (three switch transitions, three postings, the
// PSP's outcome), recorded and synced as one batch on memrepo.
func BenchmarkProjectorApply(b *testing.B) {
	payer := core.NewAccountID(core.BankNode(0), core.FirstCustomerAccount)
	payee := core.NewAccountID(core.BankNode(1), core.FirstCustomerAccount)
	repo := memrepo.New()
	// The read model applies postings only to recorded accounts.
	err := repo.CreateSandbox(context.Background(), api.Sandbox{ID: 1}, api.KeyRecord{ID: "bench", Sandbox: 1},
		[]api.Account{{ID: payer, Sandbox: 1}, {ID: payee, Sandbox: 1}})
	if err != nil {
		b.Fatal(err)
	}
	p := api.NewProjector(repo, nil, time.Second)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { p.Run(ctx); close(done) }()
	b.Cleanup(func() { cancel(); <-done })
	b.ReportAllocs()
	var txn core.TxnID
	for b.Loop() {
		txn++
		for _, o := range paymentObservations(txn, payer, payee) {
			p.Record(&o)
		}
		if err := p.Sync(ctx); err != nil {
			b.Fatal(err)
		}
	}
}

// paymentObservations are the read-model observations of a completed
// payment of 1 paisa.
func paymentObservations(txn core.TxnID, payer, payee core.AccountID) []runtime.Observation {
	at := runtimetest.Start
	sw := func(s core.SwitchState) runtime.Observation {
		return runtime.Observation{At: at, Event: core.Event{Kind: core.EvTransition, Node: core.NodeSwitch, Txn: txn,
			StateTo: s.Code()}}
	}
	post := func(m core.MsgKind, from, to core.AccountID) runtime.Observation {
		return runtime.Observation{At: at, Event: core.Event{Kind: core.EvPosting, Node: from.Bank(), Txn: txn, Msg: m,
			Account: from, Account2: to, Amount: 1}}
	}
	return []runtime.Observation{
		sw(core.SwitchInitiated),
		post(core.MsgDebitReserve, payer, core.NewAccountID(payer.Bank(), core.AcctHolds)),
		sw(core.SwitchDebitReserved),
		post(core.MsgCredit, core.NewAccountID(payee.Bank(), core.AcctReceivable), payee),
		sw(core.SwitchCreditPosted),
		post(core.MsgDebitCommit, core.NewAccountID(payer.Bank(), core.AcctHolds), core.NewAccountID(payer.Bank(), core.AcctPayable)),
		sw(core.SwitchCompleted),
		{At: at, Event: core.Event{Kind: core.EvTransition, Node: core.NodePSP, Txn: txn, StateTo: core.PSPCompleted.Code()}},
	}
}
