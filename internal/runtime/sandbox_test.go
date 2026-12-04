package runtime_test

import (
	"slices"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/ledger"
	"github.com/shAsh-cy/switchyard/internal/runtime"
	"github.com/shAsh-cy/switchyard/internal/runtime/runtimetest"
)

const (
	tenant  core.TenantID = 0x5eed
	opening core.Paise    = 10_000_00
)

var (
	alice = core.NewAccountID(core.BankNode(0), 100)
	bob   = core.NewAccountID(core.BankNode(1), 200)
)

type pathCase struct {
	name     string
	scenario runtime.Scenario
	amount   core.Paise
	want     core.PaymentStatus
	// via lists switch states the payment must pass through.
	via []core.SwitchState
}

var paths = []pathCase{
	{"normal", runtime.ScenarioNone, 500_00, core.StatusCompleted,
		[]core.SwitchState{core.SwitchDebitReserved, core.SwitchCreditPosted, core.SwitchCompleted}},
	{"insufficient funds", runtime.ScenarioNone, opening + 1, core.StatusFailed,
		[]core.SwitchState{core.SwitchFailed}},
	{"beneficiary declines", runtime.ScenarioBeneficiaryDeclines, 500_00, core.StatusReversed,
		[]core.SwitchState{core.SwitchDebitReserved, core.SwitchReversalPending, core.SwitchReversed}},
	{"credit timeout", runtime.ScenarioCreditTimeout, 500_00, core.StatusReversed,
		[]core.SwitchState{core.SwitchCreditUncertain, core.SwitchReversalPending, core.SwitchReversed}},
	{"credit result lost", runtime.ScenarioCreditResultLost, 500_00, core.StatusCompleted,
		[]core.SwitchState{core.SwitchCreditUncertain, core.SwitchCreditPosted, core.SwitchCompleted}},
}

func runPath(t *testing.T, d *runtimetest.Deployment, key core.IdemKey, c pathCase) {
	t.Helper()
	if err := d.Scenarios.Expect(key, core.Fingerprint(key), c.scenario); err != nil {
		t.Fatal(err)
	}
	txn := d.Pay(t, core.Message{Key: key, Fingerprint: core.Fingerprint(key), Payer: alice, Payee: bob,
		Amount: c.amount, Tenant: tenant})
	tr := d.Settle(t, txn)
	if tr.Status() != c.want {
		t.Fatalf("status = %s, want %s", tr.Status(), c.want)
	}
	var states []core.SwitchState
	for _, x := range tr.Transitions {
		states = append(states, x.State)
		if x.Cause == "" || x.At.IsZero() {
			t.Fatalf("transition without cause or time: %+v", x)
		}
	}
	for _, s := range c.via {
		if !slices.Contains(states, s) {
			t.Fatalf("states %v do not include %s", states, s)
		}
	}
}

// TestSandboxPathsWithFakeActors runs the paths that do not need deadlines
// on the fake actors.
func TestSandboxPathsWithFakeActors(t *testing.T) {
	d := runtimetest.Deploy(t, runtimetest.FakeRoles(), nil)
	d.OpenAccount(t, alice, opening, tenant)
	d.OpenAccount(t, bob, opening, tenant)
	for i, c := range paths[:3] {
		t.Run(c.name, func(t *testing.T) { runPath(t, d, core.IdemKey(i+1), c) })
	}
}

// TestSandboxPathsWithRealActors runs every scenario payee on the
// internal/core actors.
func TestSandboxPathsWithRealActors(t *testing.T) {
	runRealPaths(t, runtimetest.MemStores())
}

// runRealPaths runs every path on the internal/core actors on stores, then
// verifies each bank's journal.
func runRealPaths(t *testing.T, stores runtime.StoreFor) {
	d := runtimetest.DeployOn(t, runtimetest.RealRoles(), nil, stores)
	d.OpenAccount(t, alice, opening, tenant)
	d.OpenAccount(t, bob, opening, tenant)
	for i, c := range paths {
		t.Run(c.name, func(t *testing.T) { runPath(t, d, core.IdemKey(i+1), c) })
	}
	for i := range runtimetest.Banks {
		s, err := stores(core.BankNode(i))
		if err != nil {
			t.Fatal(err)
		}
		if err := ledger.VerifyJournal(s); err != nil {
			t.Fatalf("bank %d: %v", i, err)
		}
	}
}
