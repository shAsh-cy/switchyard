// Package sim is the deterministic discrete-event simulator. It runs the real
// protocol actors from internal/core against a seeded, fault-injecting
// environment: network, write-ahead-log storage, clocks, node crashes, and a
// payment workload. All nondeterminism derives from one 64-bit seed.
package sim

import "github.com/shAsh-cy/switchyard/internal/core"

// Monitor checks a run. It observes every event (after the simulator stamps
// Seq, Time, and Cause) and is asked for full audits at intervals and at the
// end. internal/invariant implements it; the simulator only consumes it.
type Monitor interface {
	core.Observer
	// Violation returns the first violation found so far, or nil.
	Violation() *core.Violation
	// Settled reports whether every submitted payment is terminal at the
	// switch and the PSP agrees. The simulator ends the quiesce phase once
	// it returns true and no message to a protocol node, timer, client
	// retry, restart, late write, or group commit is still queued.
	Settled() bool
	// Audit runs the full-scan auditors against the live actors' views.
	Audit(v Views)
	// Final runs the quiescence invariants (I7, I8, I9) once the run ends.
	Final(v Views)
}

// Views gives auditors read access to the live actors. A view is nil while
// its node is down; the simulator calls Final only when every node is up.
type Views struct {
	PSP    core.PSPView
	Switch core.SwitchView
	Banks  []core.BankView // index i is core.BankNode(i)
}
