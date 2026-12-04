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

// sinkFunc records forwarded observations.
type sinkFunc func(o *runtime.Observation)

func (f sinkFunc) Record(o *runtime.Observation) { f(o) }

// switchTransitions queues n switch transitions, txn 1 to n, before the
// projector runs, then runs it until every one is applied.
func switchTransitions(t *testing.T, model api.ReadModel, n int) []core.TxnID {
	t.Helper()
	p := api.NewProjector(model, nil, time.Second)
	var mu sync.Mutex
	var forwarded []core.TxnID
	p.Forward(sinkFunc(func(o *runtime.Observation) {
		mu.Lock()
		defer mu.Unlock()
		forwarded = append(forwarded, o.Event.Txn)
	}))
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
	mu.Lock()
	defer mu.Unlock()
	return forwarded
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
// while the writer is busy are written with one Apply, in order, and
// forwarded in order after it.
func TestProjectorBatchesQueuedObservations(t *testing.T) {
	m := &recordingModel{}
	forwarded := switchTransitions(t, m, 10)
	want := []core.TxnID{1, 2, 3, 4, 5, 6, 7, 8, 9, 10}
	checkInOrder(t, "forwarded", forwarded, want)
	checkInOrder(t, "applied", txnsOf(m.applied()), want)
	if len(m.calls) != 1 {
		t.Fatalf("%d Apply calls, want 1", len(m.calls))
	}
}

// TestProjectorFailedBatchFallsBackToSingleChanges checks that a failed
// batch costs only the changes that fail on their own.
func TestProjectorFailedBatchFallsBackToSingleChanges(t *testing.T) {
	m := &recordingModel{refuseBatches: true, bad: 3}
	forwarded := switchTransitions(t, m, 5)
	checkInOrder(t, "forwarded", forwarded, []core.TxnID{1, 2, 3, 4, 5})
	checkInOrder(t, "applied", txnsOf(m.applied()), []core.TxnID{1, 2, 4, 5})
}
