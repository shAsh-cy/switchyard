package sim

import (
	"errors"
	"fmt"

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

// StorageFactory returns the durable store of protocol node id. It is
// called once per node when a run starts. The store must start empty, apply
// a batch atomically and durably when Update returns nil, and must not
// publish a batch's staged events: the simulator does that.
type StorageFactory func(id core.NodeID) (core.Storage, error)

// StorageFaultModel selects which storage faults a run may inject.
type StorageFaultModel uint8

// Storage fault models.
const (
	// StorageFaultsProfile injects the storage faults the profile draws:
	// torn writes, crashes before the write, late writes (Update reports a
	// crash and the write lands later, unless recovery fenced it), and
	// crashes after the write.
	StorageFaultsProfile StorageFaultModel = 0
	// StorageFaultsBeforeCommit turns every storage fault the profile draws
	// into a crash before the write: nothing of the batch is durable and
	// Update returns core.ErrCrashed. This is the only model a store from
	// Config.Storage supports, because the simulator injects the fault
	// before it calls the store.
	StorageFaultsBeforeCommit StorageFaultModel = 1
)

// GroupMode selects whether protocol nodes run in groups of inputs
// committed together (docs/adr/0018-simulate-group-commit.md).
type GroupMode uint8

// Group modes.
const (
	// GroupProfile groups as the profile says: the swarm profile groups on
	// half of its seeds, the named profiles never.
	GroupProfile GroupMode = 0
	// GroupOn groups on every profile. A profile that does not group draws
	// its group parameters from the group stream.
	GroupOn GroupMode = 1
	// GroupOff never groups.
	GroupOff GroupMode = 2
)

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
	// "calm", "lossy", "partitions", "crashy", "clocks", "timeouts", or "retention".
	Profile string
	// Banks is the number of banks (default 2).
	Banks int
	// AccountsPerBank is the number of customer accounts per bank (default 4).
	AccountsPerBank int
	// Payments caps the client payment requests the workload issues,
	// duplicates and key reuses included (default 0: no cap; the workload
	// issues requests for the whole fault phase). A small cap with a short
	// FaultPhase gives a short run that shows a few payments.
	Payments int
	// Roles constructs the actors.
	Roles Roles
	// Protocol holds the protocol timeouts (default core.DefaultConfig()).
	// When left zero, a profile with tight timeouts scales the defaults
	// and a pruning profile derives the retention window from them;
	// explicit timeouts, the retention window included, are used as given.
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
	// Storage, when set, supplies every protocol node's store in place of
	// the simulator's write-ahead log. It requires StorageFaults to be
	// StorageFaultsBeforeCommit. The simulator calls the store
	// synchronously from its single thread.
	Storage StorageFactory
	// StorageFaults restricts storage faults (default StorageFaultsProfile).
	StorageFaults StorageFaultModel
	// Group selects grouped execution (default GroupProfile).
	Group GroupMode

	// protocolExplicit records that the caller set Protocol.
	protocolExplicit bool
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
	// InFlight is the number of messages to protocol nodes still queued
	// when the run ended, on the network or waiting for a group.
	InFlight int
}

// ErrConfig reports an invalid Config.
var ErrConfig = errors.New("sim: invalid config")

// ErrMaxEvents reports a run stopped by Config.MaxEvents. The Result is
// still filled in and the trace ends with an End event.
var ErrMaxEvents = errors.New("sim: event limit reached")

// ErrNodeDown reports a run whose final audit could not bring every node up,
// because an actor kept failing in Recover.
var ErrNodeDown = errors.New("sim: node down at the final audit")

// Defaults for zero Config fields.
const (
	DefaultBanks           = 2
	DefaultAccountsPerBank = 4
	DefaultAuditEvery      = 10_000
	DefaultFaultPhase      = 20 * core.Second
	DefaultLiveness        = 120 * core.Second
	DefaultMaxEvents       = 5_000_000
	// MaxAccountsPerBank bounds AccountsPerBank.
	MaxAccountsPerBank = 1 << 16
)

// Run executes one simulation to completion or to the first violation. It
// shares no state with other calls, so callers may run seeds in parallel.
func Run(cfg *Config) (Result, error) {
	if cfg == nil || cfg.Monitor == nil {
		return Result{}, ErrConfig
	}
	c := *cfg
	if err := c.resolve(); err != nil {
		return Result{}, err
	}
	s, err := newEngine(&c)
	if err != nil {
		return Result{}, err
	}
	s.begin()
	s.afterDispatch()
	s.loop()
	s.result.Events = s.seq
	s.result.End = s.nowG
	s.result.Payments = len(s.wl.reqs)
	s.result.Violation = s.violation
	s.result.InFlight = s.q.toNodes + s.waiting()
	return s.result, s.err
}

// resolve applies defaults and validates c.
func (c *Config) resolve() error {
	setDefault(&c.Banks, DefaultBanks)
	setDefault(&c.AccountsPerBank, DefaultAccountsPerBank)
	setDefault(&c.AuditEvery, DefaultAuditEvery)
	setDefault(&c.FaultPhase, DefaultFaultPhase)
	setDefault(&c.Liveness, DefaultLiveness)
	setDefault(&c.MaxEvents, DefaultMaxEvents)
	setDefault(&c.Mode, ModeCheck)
	c.protocolExplicit = c.Protocol != (core.Config{})
	if !c.protocolExplicit {
		c.Protocol = core.DefaultConfig()
	}
	switch {
	case c.Banks < 1 || c.Banks > core.MaxNodes-int(core.FirstBank):
		return fmt.Errorf("banks %d: %w", c.Banks, ErrConfig)
	case c.AccountsPerBank < 1 || c.AccountsPerBank > MaxAccountsPerBank:
		return fmt.Errorf("accounts per bank %d: %w", c.AccountsPerBank, ErrConfig)
	case c.Payments < 0:
		return fmt.Errorf("payments %d: %w", c.Payments, ErrConfig)
	case c.Roles.PSP == nil || c.Roles.Switch == nil || c.Roles.Bank == nil:
		return fmt.Errorf("missing role factory: %w", ErrConfig)
	case c.Mode != ModeCheck && c.Mode != ModeRecord:
		return fmt.Errorf("mode %d: %w", c.Mode, ErrConfig)
	case c.FaultPhase < 0 || c.Liveness < 0:
		return fmt.Errorf("negative phase duration: %w", ErrConfig)
	case c.Group > GroupOff:
		return fmt.Errorf("group mode %d: %w", c.Group, ErrConfig)
	case c.StorageFaults > StorageFaultsBeforeCommit:
		return fmt.Errorf("storage fault model %d: %w", c.StorageFaults, ErrConfig)
	case c.Storage != nil && c.StorageFaults != StorageFaultsBeforeCommit:
		return fmt.Errorf("a plugged store needs StorageFaultsBeforeCommit: %w", ErrConfig)
	}
	return nil
}

func setDefault[T comparable](v *T, def T) {
	var zero T
	if *v == zero {
		*v = def
	}
}
