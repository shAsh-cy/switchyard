package sim

import (
	"errors"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/mutation"
)

// Roles supplies the actor constructors. The simulator calls each factory at
// start and again on every restart of that node.
type Roles struct {
	PSP    core.Factory
	Switch core.Factory
	Bank   core.Factory
}

// Mode selects what a run records.
type Mode uint8

// Run modes.
const (
	// ModeCheck evaluates invariants only. This is the fast path used by search.
	ModeCheck Mode = 1
	// ModeRecord also feeds every event to Config.Recorder.
	ModeRecord Mode = 2
)

// Config describes one simulation run. Zero values select the documented
// defaults.
type Config struct {
	// Seed is the single source of all nondeterminism in the run.
	Seed uint64
	// Profile names a fault profile: "swarm" (default: derived from the seed),
	// "calm", "lossy", "partitions", "crashy", or "clocks".
	Profile string
	// Banks is the number of banks (default 2).
	Banks int
	// AccountsPerBank is the number of customer accounts per bank (default 4).
	AccountsPerBank int
	// Roles constructs the actors.
	Roles Roles
	// Protocol holds the protocol timeouts (default core.DefaultConfig()).
	Protocol core.Config
	// Mut selects injected bugs.
	Mut mutation.Set
	// Mode selects check or record (default ModeCheck).
	Mode Mode
	// Monitor checks invariants. Required.
	Monitor Monitor
	// Recorder receives every stamped event in ModeRecord. Ignored in ModeCheck.
	Recorder core.Observer
	// StateHash computes the final state hash from every node's storage, in
	// NodeID order. Optional; zero hash when nil.
	StateHash func(stores []core.Storage) uint64
	// AuditEvery runs Monitor.Audit every N events (default 10,000).
	AuditEvery uint64
	// FaultPhase is the virtual duration of the fault phase (default 20 s).
	FaultPhase core.Duration
	// Liveness bounds the quiesce phase (default 120 s). Exceeding it is an
	// I8 violation reported by Monitor.Final.
	Liveness core.Duration
	// MaxEvents aborts a run that exceeds this many events (default 5,000,000).
	MaxEvents uint64
}

// Result summarises a run.
type Result struct {
	// Events is the number of events processed.
	Events uint64
	// End is the virtual time at which the run ended.
	End core.Time
	// Payments is the number of client payment requests issued.
	Payments int
	// Violation is the first violation, or nil.
	Violation *core.Violation
	// StateHash is the final state hash, or 0 without Config.StateHash.
	StateHash uint64
	// ProfileDigest identifies the fault profile used (trace header field).
	ProfileDigest uint64
	// ProfileSummary describes the fault profile in one line for humans.
	ProfileSummary string
}

// ErrConfig reports an invalid Config.
var ErrConfig = errors.New("sim: invalid config")

// Run executes one simulation to completion or to the first violation.
func Run(cfg *Config) (Result, error) {
	if cfg == nil || cfg.Monitor == nil {
		return Result{}, ErrConfig
	}
	return Result{}, errors.New("sim: not implemented")
}
