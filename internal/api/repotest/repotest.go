// Package repotest is the conformance suite for implementations of the
// API's repositories. memrepo and pgrepo both run it, so they behave the
// same (the Liskov rule in CONTRIBUTING.md).
package repotest

import (
	"cmp"
	"context"
	"errors"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/shAsh-cy/switchyard/internal/api"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/runtime"
)

// Repo is every repository interface of package api.
type Repo interface {
	api.SandboxRepo
	api.KeyRepo
	api.AccountRepo
	api.PaymentRepo
	api.RepairModel
	api.Pinger
}

// Run executes every case against a fresh repository from fresh.
func Run(t *testing.T, fresh func(t *testing.T) Repo) {
	t.Helper()
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) { c.run(t, fresh(t)) })
	}
}

var cases = []struct {
	name string
	run  func(t *testing.T, r Repo)
}{
	{"SandboxLifecycle", testSandboxLifecycle},
	{"SandboxAccounts", testSandboxAccounts},
	{"SandboxConflicts", testSandboxConflicts},
	{"Ledger", testLedger},
	{"LedgerBatch", testLedgerBatch},
	{"Payments", testPayments},
	{"ReadModelBeforePayment", testReadModelBeforePayment},
	{"ConcurrentCreatePayment", testConcurrentCreatePayment},
	{"DeleteExpiredCascades", testDeleteExpired},
	{"ReplayedDeltaCountsOnce", testReplayedDelta},
	{"JournalMarks", testJournalMarks},
	{"DeltaOfUnknownAccount", testDeltaOfUnknownAccount},
	{"UnsettledPayments", testUnsettledPayments},
}

var t0 = time.Date(2026, 3, 4, 5, 6, 7, 0, time.UTC)

// Fixture values. Several exceed the int64 range on purpose: storage must
// keep all 64 bits of every identifier.
const (
	tenantA   core.TenantID = 0xa
	tenantB   core.TenantID = 0xfffffffffffffff0
	tenantC   core.TenantID = 7
	tenantD   core.TenantID = 9
	numA1     uint64        = 0x00ffffffffffff01
	numA2     uint64        = 17
	numB1     uint64        = 18
	numD1     uint64        = 50
	openA1    core.Paise    = 100
	openA2    core.Paise    = 200
	openB1    core.Paise    = 300
	payAmount core.Paise    = 42
	bigTxn    core.TxnID    = 0xff00000000000001
	payTxn    core.TxnID    = 0xfe00000000000009
	earlyTxn  core.TxnID    = 77
	smallTxn  core.TxnID    = 5
	noTxn     core.TxnID    = 12345

	scenarioLimit               = 10
	sameRequests                = 16
	opening       core.Paise    = 1000
	reserved      core.Paise    = 300
	stillOpen     core.Paise    = 5
	longLife      time.Duration = 48 * time.Hour
	noBank        core.NodeID   = 3
	noNumber      uint64        = 99
)

var (
	acctA1 = core.NewAccountID(core.BankNode(0), numA1)
	acctA2 = core.NewAccountID(core.BankNode(2), numA2)
	acctB1 = core.NewAccountID(core.BankNode(1), numB1)
	acctD1 = core.NewAccountID(core.BankNode(0), numD1)
)

func sandbox(id core.TenantID, origin string) api.Sandbox {
	return api.Sandbox{ID: id, CreatedAt: t0, ExpiresAt: t0.Add(time.Hour), Origin: origin}
}

func key(id string, sb core.TenantID) api.KeyRecord {
	return api.KeyRecord{ID: id, Sandbox: sb, MAC: [32]byte{1, 2, 3, byte(len(id))}}
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func seed(t *testing.T, r Repo) {
	t.Helper()
	ctx := context.Background()
	must(t, r.CreateSandbox(ctx, sandbox(tenantA, "o1"), key("aaaaaaaaaaaaaaaa", tenantA),
		[]api.Account{{ID: acctA1, Sandbox: tenantA, Label: "a1", Opening: openA1}, {ID: acctA2, Sandbox: tenantA, Label: "a2", Opening: openA2}}))
	must(t, r.CreateSandbox(ctx, sandbox(tenantB, "o1"), key("bbbbbbbbbbbbbbbb", tenantB),
		[]api.Account{{ID: acctB1, Sandbox: tenantB, Label: "b1", Opening: openB1}}))
}

func testSandboxLifecycle(t *testing.T, r Repo) {
	ctx := context.Background()
	must(t, r.Ping(ctx))
	seed(t, r)
	k, sb, err := r.LookupKey(ctx, "bbbbbbbbbbbbbbbb")
	must(t, err)
	if k != key("bbbbbbbbbbbbbbbb", tenantB) || sb.ID != tenantB || !sb.ExpiresAt.Equal(t0.Add(time.Hour)) || sb.Origin != "o1" {
		t.Fatalf("lookup = %+v %+v", k, sb)
	}
	if _, _, err := r.LookupKey(ctx, "cccccccccccccccc"); !errors.Is(err, api.ErrNotFound) {
		t.Fatalf("missing key: %v", err)
	}
	a, err := Account(ctx, r, acctA1)
	must(t, err)
	if a != (api.Account{ID: acctA1, Sandbox: tenantA, Label: "a1", Opening: openA1}) {
		t.Fatalf("account = %+v", a)
	}
	if _, err := Account(ctx, r, core.NewAccountID(noBank, noNumber)); !errors.Is(err, api.ErrNotFound) {
		t.Fatalf("missing account: %v", err)
	}
	n, err := r.CountActiveSandboxes(ctx, "o1", t0)
	must(t, err)
	if n != 2 {
		t.Fatalf("active = %d", n)
	}
	if n, _ := r.CountActiveSandboxes(ctx, "o1", t0.Add(time.Hour)); n != 0 {
		t.Fatalf("active after expiry = %d", n)
	}
}

func testSandboxConflicts(t *testing.T, r Repo) {
	ctx := context.Background()
	seed(t, r)
	err := r.CreateSandbox(ctx, sandbox(tenantC, "o2"), key("dddddddddddddddd", tenantC), []api.Account{{ID: acctA1, Sandbox: tenantC}})
	if !errors.Is(err, api.ErrConflict) {
		t.Fatalf("duplicate account: %v", err)
	}
	if _, _, err := r.LookupKey(ctx, "dddddddddddddddd"); !errors.Is(err, api.ErrNotFound) {
		t.Fatal("a failed create left its key behind")
	}
	if err := r.CreateSandbox(ctx, sandbox(tenantA, "o2"), key("eeeeeeeeeeeeeeee", tenantA), nil); !errors.Is(err, api.ErrConflict) {
		t.Fatalf("duplicate sandbox: %v", err)
	}
}

var ledgerDeltas = []api.Delta{
	{Txn: 0, Step: api.StepOpening, Available: opening, At: t0},
	{Txn: bigTxn, Step: api.StepReserve, Available: -reserved, Held: reserved, At: t0.Add(time.Second)},
	{Txn: bigTxn, Step: api.StepCommit, Held: -reserved, At: t0.Add(2 * time.Second)},
}

// testLedger applies ledgerDeltas one Apply each.
func testLedger(t *testing.T, r Repo) {
	checkLedger(t, r, func(ctx context.Context) {
		for _, d := range ledgerDeltas {
			must(t, r.Apply(ctx, []api.Change{api.DeltaChange(acctA1, d)}))
		}
	})
}

// testLedgerBatch applies ledgerDeltas with one Apply, mixed with changes
// to other records: later deltas of the batch must see earlier ones.
func testLedgerBatch(t *testing.T, r Repo) {
	checkLedger(t, r, func(ctx context.Context) {
		changes := []api.Change{api.TransitionChange(bigTxn, runtime.Transition{State: core.SwitchInitiated, At: t0})}
		for _, d := range ledgerDeltas {
			changes = append(changes, api.DeltaChange(acctA1, d), api.DeltaChange(acctA2, d))
		}
		must(t, r.Apply(ctx, append(changes, api.OutcomeChange(bigTxn, core.StatusCompleted))))
		es, err := Entries(ctx, r, acctA2, 0, 10)
		must(t, err)
		if len(es) != len(ledgerDeltas) || es[0].Seq != 3 || es[0].BalanceAfter != opening-reserved {
			t.Fatalf("entries of the second account = %+v", es)
		}
	})
}

func checkLedger(t *testing.T, r Repo, apply func(ctx context.Context)) {
	ctx := context.Background()
	seed(t, r)
	if b, err := Balance(ctx, r, acctA1); err != nil || b != (api.Balance{}) {
		t.Fatalf("empty balance = %+v, %v", b, err)
	}
	apply(ctx)
	b, err := Balance(ctx, r, acctA1)
	must(t, err)
	if b != (api.Balance{Available: opening - reserved}) {
		t.Fatalf("balance = %+v", b)
	}
	es, err := Entries(ctx, r, acctA1, 0, 2)
	must(t, err)
	if len(es) != 2 || es[0].Seq != 3 || es[0].Step != api.StepCommit || es[1].BalanceAfter != opening-reserved ||
		es[1].Txn != bigTxn || es[1].Amount != -reserved || !es[1].At.Equal(t0.Add(time.Second)) {
		t.Fatalf("entries = %+v", es)
	}
	es, err = Entries(ctx, r, acctA1, 2, 10)
	must(t, err)
	if len(es) != 1 || es[0].Seq != 1 || es[0].BalanceAfter != opening {
		t.Fatalf("second page = %+v", es)
	}
}

func payment(id core.TxnID, sb core.TenantID) api.Payment {
	return api.Payment{ID: id, Sandbox: sb, Payer: acctA1, Payee: acctA2, Amount: payAmount,
		Scenario: runtime.ScenarioCreditTimeout, CreatedAt: t0}
}

func testPayments(t *testing.T, r Repo) {
	ctx := context.Background()
	seed(t, r)
	p := payment(payTxn, tenantA)
	must(t, CreatePayment(ctx, r, p))
	must(t, CreatePayment(ctx, r, p)) // idempotent
	n, err := r.CountPayments(ctx, tenantA)
	must(t, err)
	if n != 1 {
		t.Fatalf("count = %d", n)
	}
	got, err := r.Payment(ctx, p.ID)
	must(t, err)
	if got.Status != core.StatusPending || got.Payer != acctA1 || got.Scenario != runtime.ScenarioCreditTimeout ||
		!got.CreatedAt.Equal(t0) || len(got.Transitions) != 0 || got.Sandbox != tenantA {
		t.Fatalf("payment = %+v", got)
	}
	if _, err := r.Payment(ctx, noTxn); !errors.Is(err, api.ErrNotFound) {
		t.Fatalf("missing payment: %v", err)
	}
	payer, err := r.PayerOf(ctx, p.ID)
	must(t, err)
	if payer != acctA1 {
		t.Fatalf("payer = %x", uint64(payer))
	}
	testPendingScenarios(t, r)
}

// testPendingScenarios runs after testPayments has stored payTxn with a
// scenario and no outcome.
func testPendingScenarios(t *testing.T, r Repo) {
	ctx := context.Background()
	plain := payment(payTxn+1, tenantA)
	plain.Scenario = runtime.ScenarioNone
	settled := payment(payTxn+2, tenantA)
	must(t, CreatePayment(ctx, r, plain))
	must(t, CreatePayment(ctx, r, settled))
	must(t, r.Apply(ctx, []api.Change{api.OutcomeChange(settled.ID, core.StatusReversed)}))
	got, err := r.PendingScenarios(ctx, scenarioLimit)
	must(t, err)
	if len(got) != 1 || got[payTxn] != runtime.ScenarioCreditTimeout {
		t.Fatalf("pending scenarios = %v", got)
	}
	if got, err := r.PendingScenarios(ctx, 0); err != nil || len(got) != 0 {
		t.Fatalf("pending scenarios with limit 0 = %v, %v", got, err)
	}
}

func testReadModelBeforePayment(t *testing.T, r Repo) {
	ctx := context.Background()
	seed(t, r)
	id := earlyTxn
	must(t, r.Apply(ctx, []api.Change{
		api.TransitionChange(id, runtime.Transition{State: core.SwitchInitiated, At: t0, Cause: "Pay from psp"}),
		api.TransitionChange(id, runtime.Transition{State: core.SwitchFailed, At: t0.Add(time.Millisecond),
			Cause: "ReserveReply DECLINED from bank1"}),
		api.OutcomeChange(id, core.StatusFailed),
	}))
	must(t, CreatePayment(ctx, r, payment(id, tenantA)))
	got, err := r.Payment(ctx, id)
	must(t, err)
	if got.Status != core.StatusFailed || len(got.Transitions) != 2 || got.Transitions[1].State != core.SwitchFailed ||
		got.Transitions[0].Cause != "Pay from psp" || !got.Transitions[1].At.Equal(t0.Add(time.Millisecond)) {
		t.Fatalf("payment = %+v", got)
	}
}

// testConcurrentCreatePayment stores one payment from many goroutines at
// once, as concurrent requests with one Idempotency-Key do once the PSP
// has told each of them the same transaction (ADR 0019): every call
// succeeds, and the payment is stored and counted once.
func testConcurrentCreatePayment(t *testing.T, r Repo) {
	ctx := context.Background()
	seed(t, r)
	p := payment(bigTxn, tenantA)
	errs := make([]error, sameRequests)
	var wg sync.WaitGroup
	for i := range sameRequests {
		wg.Go(func() {
			q := p
			// A later request may see a later clock; the first row wins.
			q.CreatedAt = t0.Add(time.Duration(i) * time.Second)
			errs[i] = CreatePayment(ctx, r, q)
		})
	}
	wg.Wait()
	for _, err := range errs {
		must(t, err)
	}
	n, err := r.CountPayments(ctx, tenantA)
	must(t, err)
	if n != 1 {
		t.Fatalf("count = %d, want 1", n)
	}
	got, err := r.Payment(ctx, p.ID)
	must(t, err)
	if got.Payer != p.Payer || got.Payee != p.Payee || got.Amount != p.Amount || got.Sandbox != tenantA {
		t.Fatalf("payment = %+v", got)
	}
}

func testDeleteExpired(t *testing.T, r Repo) {
	ctx := context.Background()
	seed(t, r)
	must(t, r.CreateSandbox(ctx, api.Sandbox{ID: tenantD, CreatedAt: t0, ExpiresAt: t0.Add(longLife), Origin: "o3"},
		key("ffffffffffffffff", tenantD), []api.Account{{ID: acctD1, Sandbox: tenantD}}))
	must(t, r.Apply(ctx, []api.Change{api.DeltaChange(acctA1, api.Delta{Step: api.StepOpening, Available: stillOpen, At: t0})}))
	must(t, CreatePayment(ctx, r, payment(smallTxn, tenantA)))
	must(t, r.Apply(ctx, []api.Change{api.TransitionChange(smallTxn, runtime.Transition{State: core.SwitchInitiated, At: t0})}))
	n, err := r.DeleteExpired(ctx, t0.Add(time.Hour))
	must(t, err)
	if n != 2 {
		t.Fatalf("deleted = %d", n)
	}
	if _, _, err := r.LookupKey(ctx, "aaaaaaaaaaaaaaaa"); !errors.Is(err, api.ErrNotFound) {
		t.Fatal("key survived")
	}
	if _, err := Account(ctx, r, acctA1); !errors.Is(err, api.ErrNotFound) {
		t.Fatal("account survived")
	}
	if es, _ := Entries(ctx, r, acctA1, 0, 10); len(es) != 0 {
		t.Fatal("ledger survived")
	}
	if _, err := r.Payment(ctx, smallTxn); !errors.Is(err, api.ErrNotFound) {
		t.Fatal("payment survived")
	}
	if _, _, err := r.LookupKey(ctx, "ffffffffffffffff"); err != nil {
		t.Fatalf("live sandbox deleted: %v", err)
	}
}

// Balance returns the balance of id, read with AccountRepo.Ledger.
func Balance(ctx context.Context, r api.AccountRepo, id core.AccountID) (api.Balance, error) {
	b, _, err := r.Ledger(ctx, id, 0, 0)
	return b, err //nolint:wrapcheck // a test helper
}

// Entries returns a page of the entries of id, read with
// AccountRepo.Ledger.
func Entries(ctx context.Context, r api.AccountRepo, id core.AccountID, before uint64, limit int) ([]api.Entry, error) {
	_, es, err := r.Ledger(ctx, id, before, limit)
	return es, err //nolint:wrapcheck // a test helper
}

// Account returns the account id, read with AccountRepo.Accounts, or
// api.ErrNotFound.
func Account(ctx context.Context, r api.AccountRepo, id core.AccountID) (api.Account, error) {
	got, err := r.Accounts(ctx, []core.AccountID{id})
	if err != nil {
		return api.Account{}, err //nolint:wrapcheck // a test helper
	}
	if len(got) != 1 {
		return api.Account{}, api.ErrNotFound
	}
	return got[0], nil
}

// testSandboxAccounts lists each sandbox's accounts in creation order with
// their balances, and reads several accounts at once.
func testSandboxAccounts(t *testing.T, r Repo) {
	ctx := context.Background()
	seed(t, r)
	must(t, r.Apply(ctx, []api.Change{api.DeltaChange(acctA2, ledgerDeltas[1])}))
	got, err := r.SandboxAccounts(ctx, tenantA)
	must(t, err)
	want := []api.AccountBalance{
		{Account: api.Account{ID: acctA1, Sandbox: tenantA, Label: "a1", Opening: openA1}},
		{Account: api.Account{ID: acctA2, Sandbox: tenantA, Label: "a2", Opening: openA2},
			Balance: api.Balance{Available: -reserved, Held: reserved}},
	}
	if !slices.Equal(got, want) {
		t.Fatalf("accounts of A = %+v, want %+v", got, want)
	}
	if got, err := r.SandboxAccounts(ctx, tenantC); err != nil || len(got) != 0 {
		t.Fatalf("accounts of a sandbox that does not exist = %+v, %v", got, err)
	}
	several, err := r.Accounts(ctx, []core.AccountID{acctB1, core.NewAccountID(noBank, noNumber), acctA1})
	must(t, err)
	slices.SortFunc(several, func(a, b api.Account) int { return cmp.Compare(a.ID, b.ID) })
	wantSeveral := []api.Account{want[0].Account, {ID: acctB1, Sandbox: tenantB, Label: "b1", Opening: openB1}}
	slices.SortFunc(wantSeveral, func(a, b api.Account) int { return cmp.Compare(a.ID, b.ID) })
	if !slices.Equal(several, wantSeveral) {
		t.Fatalf("accounts = %+v, want %+v", several, wantSeveral)
	}
}

// CreatePayment stores p with ChangePayment, as the Projector does.
func CreatePayment(ctx context.Context, r api.ReadModel, p api.Payment) error {
	return r.Apply(ctx, []api.Change{api.PaymentChange(&p)}) //nolint:wrapcheck // a test helper
}
