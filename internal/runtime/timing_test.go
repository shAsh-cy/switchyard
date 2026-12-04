package runtime_test

import (
	"context"
	"testing"
	"time"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/memstore"
	"github.com/shAsh-cy/switchyard/internal/runtime"
	"github.com/shAsh-cy/switchyard/internal/runtime/runtimetest"
)

// timedSwitch runs one echo actor as the switch, with stage timings that
// keep at most limit transactions.
func timedSwitch(t *testing.T, limit int) (*runtime.Runtime, *recorder, *runtime.Timings) {
	t.Helper()
	auth, err := runtime.NewLinkAuth(testRoot)
	if err != nil {
		t.Fatal(err)
	}
	rec := newRecorder()
	timings := runtime.NewTimings(limit)
	factory := func(env core.Env) (core.Actor, error) { return &echo{env: env}, nil }
	deps := runtime.Deps{Time: runtimetest.NewManualTime(time.Unix(1_700_000_000, 0)), Rand: runtime.CryptoRand{},
		Auth: auth, Sink: rec, Client: rec, Timings: timings}
	rt, err := runtime.New(runtime.Config{}, deps, []runtime.NodeSpec{
		{ID: core.NodeSwitch, Factory: factory, Store: memstore.New()}})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	rt.Start(ctx)
	t.Cleanup(func() { cancel(); rt.Wait() })
	return rt, rec, timings
}

func send(t *testing.T, rt *runtime.Runtime, rec *recorder, id core.MsgID, txn core.TxnID) {
	t.Helper()
	m := core.Message{ID: id, Txn: txn, Kind: core.MsgClientPay, To: core.NodeSwitch}
	if err := rt.Admit(&m); err != nil {
		t.Fatal(err)
	}
	rec.await(t)
}

func TestTimingsRecordCommitsPerTransaction(t *testing.T) {
	rt, rec, timings := timedSwitch(t, 16)
	send(t, rt, rec, 1, 7)
	send(t, rt, rec, 2, 7)
	st, ok := timings.Take(7)
	if !ok {
		t.Fatal("no stages recorded for txn 7")
	}
	if st.Commits() != 2 || st.Commit[runtime.RoleSwitch] <= 0 || st.SwitchCommitted.IsZero() ||
		st.Commit[runtime.RolePSP] != 0 || st.Queue[runtime.RoleSwitch] < 0 {
		t.Fatalf("stages = %+v", st)
	}
	if _, ok := timings.Take(7); ok {
		t.Fatal("Take did not forget the stages")
	}
}

func TestTimingsForgetTheOldest(t *testing.T) {
	rt, rec, timings := timedSwitch(t, 1)
	send(t, rt, rec, 1, 7)
	send(t, rt, rec, 2, 8)
	if _, ok := timings.Take(7); ok {
		t.Fatal("txn 7 was kept beyond the limit")
	}
	if _, ok := timings.Take(8); !ok {
		t.Fatal("txn 8 was forgotten")
	}
}

func TestRoles(t *testing.T) {
	if runtime.RoleOf(core.NodePSP) != runtime.RolePSP || runtime.RoleOf(core.NodeSwitch) != runtime.RoleSwitch ||
		runtime.RoleOf(core.BankNode(1)) != runtime.RoleBank || runtime.RoleBank.String() != "bank" {
		t.Fatal("roles are misnamed")
	}
}
