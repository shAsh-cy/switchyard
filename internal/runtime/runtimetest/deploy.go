package runtimetest

import (
	"context"
	goruntime "runtime"
	"testing"
	"time"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/bank"
	"github.com/shAsh-cy/switchyard/internal/core/psp"
	"github.com/shAsh-cy/switchyard/internal/core/switching"
	"github.com/shAsh-cy/switchyard/internal/memstore"
	"github.com/shAsh-cy/switchyard/internal/runtime"
)

// Banks is the number of banks in a test deployment, as in the sandbox.
const Banks = 3

// sandboxLimit bounds the trails and scenario payments of a test deployment.
const sandboxLimit = 1024

// driveTimeout bounds Drive and every wait in this package.
const driveTimeout = 10 * time.Second

// LinkKey is the root link key of test deployments.
var LinkKey = []byte("test link key, not a secret, 32 bytes long")

// Start is the manual clock's initial time.
var Start = time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)

// FakeRoles returns the fake actors of this package.
func FakeRoles() runtime.Roles {
	p, s, b := Factories()
	return runtime.Roles{PSP: p, Switch: s, Bank: b}
}

// RealRoles returns the internal/core actors, or skips the test while they
// are still stubs that refuse to construct.
func RealRoles(t testing.TB) runtime.Roles {
	t.Helper()
	roles := runtime.Roles{PSP: psp.Factory, Switch: switching.Factory, Bank: bank.Factory}
	auth, err := runtime.NewLinkAuth(LinkKey)
	if err != nil {
		t.Fatal(err)
	}
	ids, err := runtime.NewIDs(context.Background(), &runtime.MemoryEpochs{}, time.Millisecond)
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range []core.Factory{roles.PSP, roles.Switch, roles.Bank} {
		env := core.Env{Node: core.NodePSP, Clock: probeClock{}, Rand: runtime.CryptoRand{}, Net: probeNet{},
			Store: memstore.New(), Observer: core.Fanout{}, IDs: ids, Auth: auth, Config: core.DefaultConfig(), Banks: Banks}
		if _, err := f(env); err != nil {
			t.Skipf("real actors not available yet: %v", err)
		}
	}
	return roles
}

type probeClock struct{}

func (probeClock) Now() core.Time                { return 0 }
func (probeClock) Arm(core.Duration, core.Timer) {}

type probeNet struct{}

func (probeNet) Send(*core.Message) {}

// Deployment is a started sandbox on memstore and a manual clock.
type Deployment struct {
	*runtime.Sandbox
	Clock *ManualTime
}

// Deploy starts a sandbox with roles. sink, if not nil, receives every
// observation before the tracker. The deployment stops when the test ends.
func Deploy(t testing.TB, roles runtime.Roles, sink runtime.Sink) *Deployment {
	t.Helper()
	clock := NewManualTime(Start)
	auth, err := runtime.NewLinkAuth(LinkKey)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	ids, err := runtime.NewIDs(ctx, &runtime.MemoryEpochs{}, time.Millisecond)
	if err != nil {
		t.Fatal(err)
	}
	deps := runtime.Deps{Time: clock, Rand: runtime.CryptoRand{}, IDs: ids, Auth: auth, Sink: sink}
	stores := func(core.NodeID) (core.Storage, error) { return memstore.New(), nil }
	cfg := runtime.Config{Protocol: core.DefaultConfig(), Banks: Banks}
	sb, err := runtime.NewSandbox(cfg, deps, roles, stores, runtime.SandboxLimits{Trails: sandboxLimit, Scenarios: sandboxLimit})
	if err != nil {
		t.Fatal(err)
	}
	sb.Start(ctx)
	t.Cleanup(func() { cancel(); sb.Wait() })
	return &Deployment{Sandbox: sb, Clock: clock}
}

// Drive runs the deployment until done reports true. Whenever no input is
// queued or in progress it advances the manual clock to the next armed
// timer, so deadlines and retries fire without sleeping. It fails the test
// if the deployment stalls or driveTimeout passes.
func (d *Deployment) Drive(t testing.TB, done func() bool) {
	t.Helper()
	deadline := time.Now().Add(driveTimeout)
	for !done() {
		if time.Now().After(deadline) {
			t.Fatal("deployment did not reach the expected state in time")
		}
		if !d.Quiet() {
			goruntime.Gosched()
			continue
		}
		if done() {
			return
		}
		if !d.Clock.AdvanceToNext() {
			t.Fatal("deployment stalled: nothing queued and no timer armed")
		}
	}
}

// OpenAccount opens acct with an opening balance for tenant and waits for
// the bank's reply.
func (d *Deployment) OpenAccount(t testing.TB, acct core.AccountID, opening core.Paise, tenant core.TenantID) {
	t.Helper()
	id := core.MsgID(acct)
	replies, stop := d.Client.WatchReply(id)
	defer stop()
	m := core.Message{ID: id, Kind: core.MsgOpenAccount, To: acct.Bank(), Payer: acct, Amount: opening, Tenant: tenant}
	if err := d.Admit(&m); err != nil {
		t.Fatal(err)
	}
	select {
	case r := <-replies:
		if r.Result != core.ResultOpened {
			t.Fatalf("open %x: result %s", uint64(acct), r.Result)
		}
	case <-time.After(driveTimeout):
		t.Fatalf("open %x: no reply", uint64(acct))
	}
}

// Pay submits a client payment and returns the TxnID the PSP allocated.
func (d *Deployment) Pay(t testing.TB, m core.Message) core.TxnID {
	t.Helper()
	events, stop := d.Client.WatchKey(m.Key)
	defer stop()
	m.ID, m.Kind, m.To = core.MsgID(m.Key), core.MsgClientPay, core.NodePSP
	if err := d.Admit(&m); err != nil {
		t.Fatal(err)
	}
	select {
	case ev := <-events:
		return ev.Txn
	case <-time.After(driveTimeout):
		t.Fatal("payment never reached the switch")
		return 0
	}
}

// Settle drives the deployment until txn is terminal and returns its trail.
func (d *Deployment) Settle(t testing.TB, txn core.TxnID) runtime.Trail {
	t.Helper()
	var tr runtime.Trail
	d.Drive(t, func() bool {
		tr, _ = d.Tracker.Watch(txn)
		return tr.Status().Terminal()
	})
	return tr
}
