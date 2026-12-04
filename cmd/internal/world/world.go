// Package world assembles one simulation run: the real protocol actors, the
// simulator, the invariant monitor, the state hash, and, in record mode, the
// trace recorder. The CLI, the WebAssembly build, and tests share it
// (ADR 0008), so that every entry point runs exactly the same world.
package world

import (
	"errors"
	"fmt"
	"strings"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/bank"
	"github.com/shAsh-cy/switchyard/internal/core/mutation"
	"github.com/shAsh-cy/switchyard/internal/core/psp"
	"github.com/shAsh-cy/switchyard/internal/core/switching"
	"github.com/shAsh-cy/switchyard/internal/invariant"
	"github.com/shAsh-cy/switchyard/internal/sim"
	"github.com/shAsh-cy/switchyard/internal/trace"
)

// Defaults applied by Run when an Option is zero.
const (
	// DefaultBanks is the number of banks in a simulated deployment.
	DefaultBanks = 2
	// DefaultProfile names the fault profile derived from the seed.
	DefaultProfile = "swarm"
)

// recordHint pre-sizes the trace buffer, in events, so that typical runs do
// not regrow it.
const recordHint = 1 << 16

// ErrOptions reports invalid Options.
var ErrOptions = errors.New("world: invalid options")

// Options selects one run. Zero values select the documented defaults.
type Options struct {
	// Seed is the single source of nondeterminism.
	Seed uint64
	// Profile names the fault profile (DefaultProfile when empty).
	Profile string
	// Mutations selects injected bugs. Empty in builds without the mutation tag.
	Mutations mutation.Set
	// Mode is sim.ModeCheck (default) or sim.ModeRecord.
	Mode sim.Mode
	// Banks is the number of banks (DefaultBanks when zero).
	Banks int
	// AccountsPerBank is the number of genesis customer accounts per bank
	// (the simulator's default when zero).
	AccountsPerBank int
	// Payments caps the client payment requests of the workload (no cap
	// when zero). See sim.Config.Payments.
	Payments int
	// Liveness overrides the simulator's liveness bound when nonzero.
	Liveness core.Duration
	// FaultPhase overrides the simulator's fault phase duration when nonzero.
	FaultPhase core.Duration
	// Storage, when set, supplies every protocol node's store in place of
	// the simulator's write-ahead log (sim.Config.Storage). It requires
	// StorageFaults = sim.StorageFaultsBeforeCommit.
	Storage sim.StorageFactory
	// StorageFaults restricts storage faults (sim.Config.StorageFaults).
	StorageFaults sim.StorageFaultModel
	// Group forces grouped execution on or off (sim.Config.Group); the
	// default groups as the profile says.
	Group sim.GroupMode
}

// Size is the workload size of a run: how many payments the client issues
// and how many banks and accounts it pays between. Zero fields select the
// defaults, which keep every run as it was before Size existed.
type Size struct {
	Payments        int
	AccountsPerBank int
	Banks           int
}

// SetSize copies s into o.
func (o *Options) SetSize(s Size) {
	o.Payments, o.AccountsPerBank, o.Banks = s.Payments, s.AccountsPerBank, s.Banks
}

// Outcome is the result of one run.
type Outcome struct {
	// Result is the simulator's summary, including the first violation.
	Result sim.Result
	// Trace is the complete trace file in record mode, nil in check mode.
	Trace []byte
}

// Roles returns the real protocol actors.
func Roles() sim.Roles {
	return sim.Roles{PSP: psp.Factory, Switch: switching.Factory, Bank: bank.Factory}
}

// withDefaults returns o with zero fields replaced by defaults.
func (o Options) withDefaults() (Options, error) {
	if o.Profile == "" {
		o.Profile = DefaultProfile
	}
	if o.Banks == 0 {
		o.Banks = DefaultBanks
	}
	if o.Mode == 0 {
		o.Mode = sim.ModeCheck
	}
	if o.Banks < 1 || o.Banks > core.MaxNodes-int(core.FirstBank) {
		return o, fmt.Errorf("%d banks: %w", o.Banks, ErrOptions)
	}
	if o.AccountsPerBank < 0 || o.AccountsPerBank > sim.MaxAccountsPerBank || o.Payments < 0 {
		return o, fmt.Errorf("%d accounts per bank, %d payments: %w", o.AccountsPerBank, o.Payments, ErrOptions)
	}
	if o.Mode != sim.ModeCheck && o.Mode != sim.ModeRecord {
		return o, fmt.Errorf("mode %d: %w", o.Mode, ErrOptions)
	}
	return o, nil
}

// Header returns the trace header for o, with the profile digest that the
// simulator reported. Zero Banks counts as DefaultBanks.
func (o Options) Header(profileDigest uint64) trace.Header {
	if o.Banks == 0 {
		o.Banks = DefaultBanks
	}
	return trace.Header{
		Seed:          o.Seed,
		Mutations:     o.Mutations.Bits(),
		ProfileDigest: profileDigest,
		Nodes:         uint8(int(core.FirstBank) + o.Banks),
		Banks:         uint8(o.Banks),
	}
}

// Run executes one simulation. In record mode the Outcome carries the trace.
func Run(opts Options) (Outcome, error) {
	o, err := opts.withDefaults()
	if err != nil {
		return Outcome{}, err
	}
	cfg := sim.Config{
		Seed:       o.Seed,
		Profile:    o.Profile,
		Banks:      o.Banks,
		Roles:      Roles(),
		Mut:        o.Mutations,
		Mode:       o.Mode,
		Monitor:    invariant.New(),
		StateHash:  trace.StateHash,
		FaultPhase: o.FaultPhase,
		Liveness:   o.Liveness,

		AccountsPerBank: o.AccountsPerBank,
		Payments:        o.Payments,
		Storage:         o.Storage,
		StorageFaults:   o.StorageFaults,
		Group:           o.Group,
	}
	var rec *trace.Recorder
	if o.Mode == sim.ModeRecord {
		rec = trace.NewRecorder(o.Header(0), recordHint)
		cfg.Recorder = rec
	}
	res, err := sim.Run(&cfg)
	if err != nil {
		return Outcome{Result: res}, fmt.Errorf("world: seed %d: %w", o.Seed, err)
	}
	out := Outcome{Result: res}
	if rec != nil {
		if err := rec.Err(); err != nil {
			return out, fmt.Errorf("world: seed %d: %w", o.Seed, err)
		}
		rec.SetHeader(o.Header(res.ProfileDigest))
		out.Trace = rec.Bytes()
	}
	return out, nil
}

// ParseMutations parses a comma-separated list such as "M01,M04". An empty
// list selects no mutations. Naming any mutation in a binary built without
// the mutation tag returns mutation.ErrDisabled.
func ParseMutations(list string) (mutation.Set, error) {
	var ids []mutation.ID
	for _, name := range strings.Split(list, ",") {
		name = strings.TrimSpace(name)
		if name == "" {
			continue
		}
		id, err := mutation.ParseID(name)
		if err != nil {
			return mutation.Set{}, fmt.Errorf("mutation %q: %w", name, err)
		}
		ids = append(ids, id)
	}
	return mutation.New(ids...)
}

// Group mode names, as accepted by ParseGroup.
const (
	GroupProfileName = "profile"
	GroupOnName      = "on"
	GroupOffName     = "off"
)

// ParseGroup parses a group mode name: "profile" (or empty), "on", or "off".
func ParseGroup(name string) (sim.GroupMode, error) {
	switch name {
	case "", GroupProfileName:
		return sim.GroupProfile, nil
	case GroupOnName:
		return sim.GroupOn, nil
	case GroupOffName:
		return sim.GroupOff, nil
	}
	return 0, fmt.Errorf("group %q, want profile, on, or off: %w", name, ErrOptions)
}

// GroupName returns the name of a group mode, as ParseGroup accepts it.
func GroupName(m sim.GroupMode) string {
	switch m {
	case sim.GroupOn:
		return GroupOnName
	case sim.GroupOff:
		return GroupOffName
	case sim.GroupProfile:
	}
	return GroupProfileName
}

// MutationNames formats s as a comma-separated list such as "M01,M04", or
// the empty string when no mutation is enabled.
func MutationNames(s mutation.Set) string {
	var names []string
	for _, id := range mutation.All() {
		if s.Bits()&(1<<id) != 0 {
			names = append(names, id.Name())
		}
	}
	return strings.Join(names, ",")
}
