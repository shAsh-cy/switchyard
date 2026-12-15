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
// PSP's state. Status is the PSP's view, which never holds a terminal
// status it has not received from the switch; Settled is the status the
// switch has durably decided, which the PSP's view reaches one commit
// later.
type Trail struct {
	Transitions []Transition
	PSP         core.PSPState
}

// Status returns the payment status the PSP would report. A trail exists
// only for a payment that was submitted, so before the PSP's record is
// durable the payment is PENDING, not the UNKNOWN the PSP gives a key it
// has never seen.
func (t *Trail) Status() core.PaymentStatus {
	if t.PSP == core.PSPNone {
		return core.StatusPending
	}
	return t.PSP.Status()
}

// Settled returns the terminal status of the payment once the switch has
// durably decided one or the PSP holds one, and PENDING before that. The
// switch decides the status at its first transition whose
// core.SwitchState.Status is terminal: a terminal state, or CREDIT_POSTED,
// which reports COMPLETED (docs/adr/0024-report-completion-at-credit-posted.md).
// It runs ahead of Status by the PSP's commit of the switch's
// notification. The switch's transitions are observed only with the commit
// that made them durable (ADR 0013), and a decided status never changes
// (I5), so the PSP reports the same status once it learns it (ADR 0016).
func (t *Trail) Settled() core.PaymentStatus {
	if st := t.Status(); st.Terminal() {
		return st
	}
	for _, tr := range t.Transitions {
		if st := tr.State.Status(); st.Terminal() {
			return st
		}
	}
	return core.StatusPending
}

// Finished reports whether the switch has reached a terminal state, after
// which it commits nothing more for the payment. A completed payment is
// settled at CREDIT_POSTED and finished one bank commit and one switch
// commit later, at COMPLETED.
func (t *Trail) Finished() bool {
	n := len(t.Transitions)
	return n > 0 && t.Transitions[n-1].State.Terminal()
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
	return t.await(ctx, txn, (*Trail).Status)
}

// AwaitSettled is Await with Settled in place of Status: it returns as
// soon as the switch's deciding transition is observed, usually one PSP
// commit before Await would.
func (t *Tracker) AwaitSettled(ctx context.Context, txn core.TxnID) Trail {
	return t.await(ctx, txn, (*Trail).Settled)
}

func (t *Tracker) await(ctx context.Context, txn core.TxnID, status func(*Trail) core.PaymentStatus) Trail {
	for {
		tr, changed := t.Watch(txn)
		if status(&tr).Terminal() {
			return tr
		}
		select {
		case <-ctx.Done():
			return tr
		case <-changed:
		}
	}
}
