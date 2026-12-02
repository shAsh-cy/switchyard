package runtime

import (
	"context"
	"sync"
	"time"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// Transition is one switch state change of a payment, with the wall-clock
// time it was observed and the input that caused it.
type Transition struct {
	State core.SwitchState
	At    time.Time
	Cause string
}

// Trail is the audit trail of one payment: the switch's transitions and the
// PSP's state. The status reported to clients comes from the PSP, which
// never reports a terminal status it has not received from the switch.
type Trail struct {
	Transitions []Transition
	PSP         core.PSPState
}

// Status returns the payment status the PSP would report.
func (t *Trail) Status() core.PaymentStatus {
	switch t.PSP {
	case core.PSPCompleted:
		return core.StatusCompleted
	case core.PSPFailed:
		return core.StatusFailed
	case core.PSPReversed:
		return core.StatusReversed
	case core.PSPNone, core.PSPSubmitted, core.PSPPending:
	}
	return core.StatusPending
}

// Tracker is a Sink that keeps the audit trail of recent payments in memory
// and wakes waiters when a trail changes. It holds at most limit trails and
// forgets the oldest first; the API persists terminal outcomes.
type Tracker struct {
	mu     sync.Mutex
	limit  int
	trails map[core.TxnID]*trailEntry
	order  []core.TxnID
}

type trailEntry struct {
	trail   Trail
	changed chan struct{}
}

// NewTracker returns a Tracker holding at most limit trails.
func NewTracker(limit int) *Tracker {
	return &Tracker{limit: max(1, limit), trails: map[core.TxnID]*trailEntry{}}
}

// Record implements Sink. It keeps switch and PSP transitions.
func (t *Tracker) Record(o *Observation) {
	e := &o.Event
	if e.Kind != core.EvTransition || (e.Node != core.NodeSwitch && e.Node != core.NodePSP) {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	entry := t.entry(e.Txn)
	if e.Node == core.NodeSwitch {
		entry.trail.Transitions = append(entry.trail.Transitions,
			Transition{State: core.SwitchState(e.StateTo), At: o.At, Cause: o.Cause.String()})
	} else {
		entry.trail.PSP = core.PSPState(e.StateTo)
	}
	close(entry.changed)
	entry.changed = make(chan struct{})
}

// entry returns the entry of txn, creating it and evicting the oldest one
// beyond the limit. The caller holds t.mu.
func (t *Tracker) entry(txn core.TxnID) *trailEntry {
	if e, ok := t.trails[txn]; ok {
		return e
	}
	e := &trailEntry{changed: make(chan struct{})}
	t.trails[txn] = e
	t.order = append(t.order, txn)
	for len(t.order) > t.limit {
		old := t.order[0]
		t.order = t.order[1:]
		if o, ok := t.trails[old]; ok {
			close(o.changed)
			delete(t.trails, old)
		}
	}
	return e
}

// Watch returns a copy of the trail of txn and a channel that is closed on
// its next change.
func (t *Tracker) Watch(txn core.TxnID) (Trail, <-chan struct{}) {
	t.mu.Lock()
	defer t.mu.Unlock()
	e := t.entry(txn)
	tr := e.trail
	tr.Transitions = append([]Transition(nil), tr.Transitions...)
	return tr, e.changed
}

// Await returns the trail of txn once its status is terminal, or the
// latest trail when ctx ends. It wakes only on changes, never on a timer.
func (t *Tracker) Await(ctx context.Context, txn core.TxnID) Trail {
	for {
		tr, changed := t.Watch(txn)
		if tr.Status().Terminal() {
			return tr
		}
		select {
		case <-ctx.Done():
			return tr
		case <-changed:
		}
	}
}
