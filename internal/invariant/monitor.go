// Package invariant checks the invariants of docs/INVARIANTS.md.
//
// Monitor implements sim.Monitor. It composes one type per invariant behind
// three small interfaces: an eventChecker sees every event in O(1), an
// auditor re-verifies the same invariant by a full scan of the actors'
// views, and a quiescenceChecker runs once at the end of a run. I1 to I6
// are event checkers and auditors; I7 to I9 are quiescence checkers; I11
// is an event checker only (no view holds past replies). Adding
// an invariant adds a type and one line in New; it does not change the
// others.
//
// Checkers share one read-only model of what the events have shown (facts):
// a mirror balance per account, the switch and PSP state per transaction,
// and posting counts per transaction and step. The Monitor shows each event
// to the checkers first, then applies it to the model, so every checker
// compares an event against the state before it.
package invariant

import (
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/sim"
)

// eventChecker checks one invariant incrementally. observe must do O(1) work
// and must not allocate unless it reports a violation.
type eventChecker interface {
	observe(e *core.Event, f *facts, r *reporter)
}

// auditor re-verifies one invariant from the live views.
type auditor interface {
	audit(s *snapshot, f *facts, r *reporter)
}

// quiescenceChecker checks one invariant once the run has ended.
type quiescenceChecker interface {
	final(s *snapshot, f *facts, r *reporter)
}

// Monitor checks every invariant of a run. It implements sim.Monitor. The
// zero value is not usable; call New. A Monitor checks one run.
type Monitor struct {
	facts    facts
	rep      reporter
	snap     snapshot
	checkers []eventChecker
	auditors []auditor
	finals   []quiescenceChecker
}

var _ sim.Monitor = (*Monitor)(nil)

// New returns a Monitor for one run.
func New() *Monitor {
	i1 := &doubleEntry{}
	i2 := &noDoubleApply{}
	i3 := &atomicity{}
	i4 := &noOverdraft{}
	i5 := &stableOutcomes{}
	i6 := &idempotency{}
	return &Monitor{
		checkers: []eventChecker{i1, i2, i3, i4, i5, i6, &replyStability{}},
		auditors: []auditor{i1, i2, i3, i4, i5, i6},
		// I8 runs first: I7 and I9 assume every payment is terminal.
		finals: []quiescenceChecker{&terminality{}, &conservation{}, &outcomeAgreement{}},
	}
}

// Observe implements core.Observer. Events must be stamped by the simulator.
// After the first violation the checkers stop, but the model is still
// updated so that Settled stays accurate.
func (m *Monitor) Observe(e *core.Event) {
	if !m.rep.failed() {
		for _, c := range m.checkers {
			c.observe(e, &m.facts, &m.rep)
		}
	}
	m.facts.apply(e)
}

// Violation returns the first violation found, or nil.
func (m *Monitor) Violation() *core.Violation { return m.rep.first }

// Settled reports whether every payment seen at the PSP or the switch is
// terminal at the switch and the PSP holds the same outcome.
func (m *Monitor) Settled() bool { return m.facts.unsettled == 0 }

// Audit runs the full-scan auditors of I1 to I6 against v. A view that is nil
// because its node is down is skipped.
func (m *Monitor) Audit(v sim.Views) {
	if m.rep.failed() {
		return
	}
	m.snap.load(v, &m.facts)
	m.runAuditors()
}

// Final runs the auditors of I1 to I6 and then the quiescence checks I8, I7,
// and I9. The simulator calls it once, with every node up. If the payments
// are not settled when Final is called, the liveness bound was exceeded,
// which is a violation of I8.
func (m *Monitor) Final(v sim.Views) {
	if m.rep.failed() {
		return
	}
	m.snap.load(v, &m.facts)
	m.runAuditors()
	for _, q := range m.finals {
		q.final(&m.snap, &m.facts, &m.rep)
	}
}

func (m *Monitor) runAuditors() {
	for _, a := range m.auditors {
		a.audit(&m.snap, &m.facts, &m.rep)
	}
}
