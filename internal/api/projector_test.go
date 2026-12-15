package api_test

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/shAsh-cy/switchyard/internal/api"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/runtime"
)

// recordingModel records each Apply call. It refuses any batch of more
// than one change when refuseBatches is set, and any change of txn bad.
type recordingModel struct {
	mu            sync.Mutex
	calls         [][]api.Change
	refuseBatches bool
	bad           core.TxnID
}

var errRefused = errors.New("refused")

func (m *recordingModel) Apply(_ context.Context, changes []api.Change) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.refuseBatches && len(changes) > 1 {
		return errRefused
	}
	for _, c := range changes {
		if c.Txn == m.bad {
			return errRefused
		}
	}
	m.calls = append(m.calls, append([]api.Change(nil), changes...))
	return nil
}

func (*recordingModel) PayerOf(context.Context, core.TxnID) (core.AccountID, error) {
	return 0, api.ErrNotFound
}

func (m *recordingModel) applied() []api.Change {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []api.Change
	for _, c := range m.calls {
		out = append(out, c...)
	}
	return out
}

// switchTransitions queues n switch transitions, txn 1 to n, before the
// projector runs, then runs it until every one is applied.
func switchTransitions(t *testing.T, model api.ReadModel, n int) {
	t.Helper()
	p := api.NewProjector(model, nil, time.Second)
	for i := 1; i <= n; i++ {
		p.Record(&runtime.Observation{Event: core.Event{Kind: core.EvTransition, Node: core.NodeSwitch,
			Txn: core.TxnID(i), StateTo: core.SwitchInitiated.Code()}})
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go p.Run(ctx)
	if err := p.Sync(t.Context()); err != nil {
		t.Fatal(err)
	}
}

func checkInOrder(t *testing.T, what string, txns []core.TxnID, want []core.TxnID) {
	t.Helper()
	if len(txns) != len(want) {
		t.Fatalf("%s: %v, want %v", what, txns, want)
	}
	for i := range want {
		if txns[i] != want[i] {
			t.Fatalf("%s: %v, want %v", what, txns, want)
		}
	}
}

func txnsOf(changes []api.Change) []core.TxnID {
	out := make([]core.TxnID, 0, len(changes))
	for _, c := range changes {
		out = append(out, c.Txn)
	}
	return out
}

// TestProjectorBatchesQueuedObservations checks that observations queued
// while the writer is busy are written with one Apply, in order.
func TestProjectorBatchesQueuedObservations(t *testing.T) {
	m := &recordingModel{}
	switchTransitions(t, m, 10)
	want := []core.TxnID{1, 2, 3, 4, 5, 6, 7, 8, 9, 10}
	checkInOrder(t, "applied", txnsOf(m.applied()), want)
	if len(m.calls) != 1 {
		t.Fatalf("%d Apply calls, want 1", len(m.calls))
	}
}

// TestProjectorOutcomeFromSwitch checks that the switch's terminal
// transition writes the outcome in the same Apply, and that the PSP's
// transitions write nothing.
func TestProjectorOutcomeFromSwitch(t *testing.T) {
	m := &recordingModel{}
	p := api.NewProjector(m, nil, time.Second)
	p.Record(&runtime.Observation{Event: core.Event{Kind: core.EvTransition, Node: core.NodeSwitch,
		Txn: 7, StateTo: core.SwitchReversed.Code()}})
	p.Record(&runtime.Observation{Event: core.Event{Kind: core.EvTransition, Node: core.NodePSP,
		Txn: 7, StateTo: core.PSPReversed.Code()}})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go p.Run(ctx)
	if err := p.Sync(t.Context()); err != nil {
		t.Fatal(err)
	}
	got := m.applied()
	if len(m.calls) != 1 || len(got) != 2 {
		t.Fatalf("calls = %+v", m.calls)
	}
	if got[0].Kind != api.ChangeTransition || got[1].Kind != api.ChangeOutcome || got[1].Status != core.StatusReversed {
		t.Fatalf("changes = %+v", got)
	}
}

// TestProjectorOutcomeAtCreditPosted checks that CREDIT_POSTED, which
// decides COMPLETED, writes the outcome, and that COMPLETED writes the
// same outcome again.
func TestProjectorOutcomeAtCreditPosted(t *testing.T) {
	m := &recordingModel{}
	p := api.NewProjector(m, nil, time.Second)
	for _, st := range []core.SwitchState{core.SwitchCreditUncertain, core.SwitchCreditPosted, core.SwitchCompleted} {
		p.Record(&runtime.Observation{Event: core.Event{Kind: core.EvTransition, Node: core.NodeSwitch,
			Txn: 7, StateTo: st.Code()}})
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go p.Run(ctx)
	if err := p.Sync(t.Context()); err != nil {
		t.Fatal(err)
	}
	var kinds []api.ChangeKind
	for _, c := range m.applied() {
		kinds = append(kinds, c.Kind)
		if c.Kind == api.ChangeOutcome && c.Status != core.StatusCompleted {
			t.Fatalf("outcome %s", c.Status)
		}
	}
	want := []api.ChangeKind{api.ChangeTransition, api.ChangeTransition, api.ChangeOutcome,
		api.ChangeTransition, api.ChangeOutcome}
	if len(kinds) != len(want) {
		t.Fatalf("changes %v, want %v", kinds, want)
	}
	for i := range want {
		if kinds[i] != want[i] {
			t.Fatalf("changes %v, want %v", kinds, want)
		}
	}
}

// TestProjectorFailedBatchFallsBackToSingleChanges checks that a failed
// batch costs only the changes that fail on their own.
func TestProjectorFailedBatchFallsBackToSingleChanges(t *testing.T) {
	m := &recordingModel{refuseBatches: true, bad: 3}
	switchTransitions(t, m, 5)
	checkInOrder(t, "applied", txnsOf(m.applied()), []core.TxnID{1, 2, 4, 5})
}

// TestProjectorStoresPaymentWithObservations checks that a payment row
// queued with Store is written in the same Apply as the observations
// queued around it, in order, and that its result reaches done: nil when
// its write succeeds, the error when it fails on its own.
func TestProjectorStoresPaymentWithObservations(t *testing.T) {
	m := &recordingModel{refuseBatches: true, bad: 7}
	p := api.NewProjector(m, nil, time.Second)
	ok, refused := make(chan error, 1), make(chan error, 1)
	p.Store(&api.Payment{ID: 6}, ok)
	p.Record(&runtime.Observation{Event: core.Event{Kind: core.EvTransition, Node: core.NodeSwitch,
		Txn: 6, StateTo: core.SwitchInitiated.Code()}})
	p.Store(&api.Payment{ID: 7}, refused)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go p.Run(ctx)
	if err := p.Sync(t.Context()); err != nil {
		t.Fatal(err)
	}
	if err := <-ok; err != nil {
		t.Fatalf("stored payment: %v", err)
	}
	if err := <-refused; !errors.Is(err, errRefused) {
		t.Fatalf("refused payment: %v, want %v", err, errRefused)
	}
	got := m.applied()
	if len(got) != 2 || got[0].Kind != api.ChangePayment || got[0].Payment.ID != 6 || got[1].Kind != api.ChangeTransition {
		t.Fatalf("applied %+v, want the payment row then its transition", got)
	}

	// With one Apply per batch, the row and the transition share it.
	m = &recordingModel{}
	p = api.NewProjector(m, nil, time.Second)
	p.Store(&api.Payment{ID: 8}, ok)
	p.Record(&runtime.Observation{Event: core.Event{Kind: core.EvTransition, Node: core.NodeSwitch,
		Txn: 8, StateTo: core.SwitchInitiated.Code()}})
	go p.Run(ctx)
	if err := p.Sync(t.Context()); err != nil {
		t.Fatal(err)
	}
	if err := <-ok; err != nil || len(m.calls) != 1 || len(m.calls[0]) != 2 {
		t.Fatalf("err %v, calls %+v, want one Apply of both changes", err, m.calls)
	}
}

// TestProjectorStoreAfterStop checks that Store answers at once once the
// writer has stopped.
func TestProjectorStoreAfterStop(t *testing.T) {
	p := api.NewProjector(&recordingModel{}, nil, time.Second)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	p.Run(ctx)
	done := make(chan error, 1)
	p.Store(&api.Payment{ID: 1}, done)
	if err := <-done; !errors.Is(err, api.ErrProjectorStopped) {
		t.Fatalf("Store after stop: %v", err)
	}
}
