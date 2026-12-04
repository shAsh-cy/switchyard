package api_test

import (
	"context"
	"testing"
	"time"

	"github.com/shAsh-cy/switchyard/internal/api"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/runtime"
)

func transitionOf(txn core.TxnID) *runtime.Observation {
	return &runtime.Observation{Event: core.Event{Kind: core.EvTransition, Node: core.NodeSwitch, Txn: txn,
		StateTo: core.SwitchInitiated.Code()}}
}

// running starts p and stops it when the test ends.
func running(t *testing.T, p *api.Projector) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { p.Run(ctx); close(done) }()
	t.Cleanup(func() { cancel(); <-done })
}

// TestProjectorWritesWhenRead checks that observations recorded while the
// writer is idle wait for a reader and are then written with one Apply.
func TestProjectorWritesWhenRead(t *testing.T) {
	m := &recordingModel{}
	p := api.NewProjector(m, nil, time.Second, api.WithProjectorDelay(time.Hour))
	running(t, p)
	for i := 1; i <= 3; i++ {
		p.Record(transitionOf(core.TxnID(i)))
	}
	if err := p.Sync(t.Context()); err != nil {
		t.Fatal(err)
	}
	checkInOrder(t, "applied", txnsOf(m.applied()), []core.TxnID{1, 2, 3})
	if len(m.calls) != 1 {
		t.Fatalf("%d Apply calls, want 1", len(m.calls))
	}
}

// TestProjectorWritesAfterItsDelay checks that observations nobody reads
// are written once the delay has passed.
func TestProjectorWritesAfterItsDelay(t *testing.T) {
	m := &notifyingModel{applies: make(chan struct{}, 1)}
	p := api.NewProjector(m, nil, time.Second, api.WithProjectorDelay(time.Millisecond))
	running(t, p)
	p.Record(transitionOf(1))
	select {
	case <-m.applies:
	case <-time.After(5 * time.Second):
		t.Fatal("the observation was never written")
	}
}

// notifyingModel signals every Apply.
type notifyingModel struct {
	recordingModel
	applies chan struct{}
}

func (m *notifyingModel) Apply(ctx context.Context, changes []api.Change) error {
	err := m.recordingModel.Apply(ctx, changes)
	m.applies <- struct{}{}
	return err
}
