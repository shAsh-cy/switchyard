package runtimetest

import (
	"context"
	goruntime "runtime"
	"sync"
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

// RealRoles returns the internal/core actors.
func RealRoles() runtime.Roles {
	return runtime.Roles{PSP: psp.Factory, Switch: switching.Factory, Bank: bank.Factory}
}

// Deployment is a started sandbox on a manual clock.
type Deployment struct {
	*runtime.Sandbox
	Clock *ManualTime
	// Stores is the storage of each actor.
	Stores runtime.StoreFor
	cancel context.CancelFunc
}

// Stop stops every actor and waits for them, as the end of the process
// would. Another deployment may then run on the same storage.
func (d *Deployment) Stop() {
	d.cancel()
	d.Wait()
}

// MemStores returns a store source that keeps one memstore per node, so an
// actor rebuilt after a failure recovers what it committed.
func MemStores() runtime.StoreFor {
	var mu sync.Mutex
	stores := map[core.NodeID]core.Storage{}
	return func(n core.NodeID) (core.Storage, error) {
		mu.Lock()
		defer mu.Unlock()
		s, ok := stores[n]
		if !ok {
			s = memstore.New()
			stores[n] = s
		}
		return s, nil
	}
}

// Deploy starts a sandbox with roles on memstore. sink, if not nil,
// receives every observation before the tracker. The deployment stops when
// the test ends.
func Deploy(t testing.TB, roles runtime.Roles, sink runtime.Sink) *Deployment {
	t.Helper()
	return DeployOn(t, roles, sink, MemStores())
}

// DeployOn is Deploy on the given storage.
func DeployOn(t testing.TB, roles runtime.Roles, sink runtime.Sink, stores runtime.StoreFor) *Deployment {
	t.Helper()
	return DeployWithHook(t, roles, sink, stores, nil)
}

// DeployWithHook is DeployOn with a recovery hook, which may be nil.
func DeployWithHook(t testing.TB, roles runtime.Roles, sink runtime.Sink, stores runtime.StoreFor,
	hook runtime.RecoveryHook) *Deployment {
	t.Helper()
	return deploy(t, roles, sink, stores, core.DefaultConfig(), hook)
}

// DeployWith is DeployOn with the given protocol configuration.
func DeployWith(t testing.TB, roles runtime.Roles, sink runtime.Sink, stores runtime.StoreFor, protocol core.Config) *Deployment {
	t.Helper()
	return deploy(t, roles, sink, stores, protocol, nil)
}

// deploy starts the sandbox with a protocol configuration and an optional recovery hook.
func deploy(t testing.TB, roles runtime.Roles, sink runtime.Sink, stores runtime.StoreFor, protocol core.Config,
	hook runtime.RecoveryHook) *Deployment {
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
	deps := runtime.Deps{Time: clock, Rand: runtime.CryptoRand{}, IDs: ids, Auth: auth, Sink: sink, Recovery: hook}
	cfg := runtime.Config{Protocol: protocol, Banks: Banks}
	sb, err := runtime.NewSandbox(cfg, deps, roles, stores, runtime.SandboxLimits{Trails: sandboxLimit, Scenarios: sandboxLimit})
	if err != nil {
		t.Fatal(err)
	}
	sb.Start(ctx)
	d := &Deployment{Sandbox: sb, Clock: clock, Stores: stores, cancel: cancel}
	t.Cleanup(d.Stop)
	return d
}

// Drive runs the deployment until done reports true. Whenever no input is
// queued or in progress it advances the manual clock to the next armed
// timer, so deadlines and retries fire without sleeping. It fails the test
// if done is still false when driveTimeout passes.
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
			// Nothing queued and no timer armed: an asynchronous sink,
			// such as the API's projector, may still be catching up.
			goruntime.Gosched()
		}
	}
}

// AwaitReady waits until every actor has recovered. A recovery that failed
// is retried after a backoff on the manual clock, during which Drive does
// not advance it, so AwaitReady advances the clock until every actor is
// ready. It fails the test if that takes longer than driveTimeout.
func (d *Deployment) AwaitReady(t testing.TB) {
	t.Helper()
	deadline := time.Now().Add(driveTimeout)
	for !d.Ready() {
		if time.Now().After(deadline) {
			t.Fatal("the actors did not recover in time")
		}
		if !d.Clock.AdvanceToNext() {
			goruntime.Gosched()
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
	events, stop := d.Client.WatchKey(m.Key, m.Fingerprint)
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

// Settle drives the deployment until the PSP holds txn's terminal status
// and the switch has reached a terminal state, and returns its trail. The
// PSP may hold COMPLETED while the switch is still at CREDIT_POSTED
// (runtime.Trail.Finished).
func (d *Deployment) Settle(t testing.TB, txn core.TxnID) runtime.Trail {
	t.Helper()
	var tr runtime.Trail
	d.Drive(t, func() bool {
		tr, _ = d.Tracker.Watch(txn)
		return tr.Status().Terminal() && tr.Finished()
	})
	return tr
}
