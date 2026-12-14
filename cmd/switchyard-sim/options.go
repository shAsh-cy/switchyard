package main

import (
	"flag"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/shAsh-cy/switchyard/cmd/internal/world"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/sim"
)

// defaultSeed is the seed of run and replay when --seed is not given.
const defaultSeed = 1

// simFlags are the flags that select a simulated world.
type simFlags struct {
	seed       uint64
	profile    string
	mutations  string
	liveness   time.Duration
	faultPhase time.Duration
	group      string
	size       world.Size
}

// register adds the world flags except --seed.
func (s *simFlags) register(fs *flag.FlagSet) {
	fs.StringVar(&s.profile, "profile", world.DefaultProfile,
		"fault `profile`: swarm, calm, lossy, partitions, crashy, clocks, timeouts, or retention")
	fs.StringVar(&s.mutations, "mutations", "", "comma-separated injected bugs, for example M01,M04 (needs -tags mutation)")
	fs.DurationVar(&s.liveness, "liveness", 0, "liveness bound in virtual time after healing (0: simulator default)")
	fs.DurationVar(&s.faultPhase, "fault-phase", 0, "virtual duration of the fault phase (0: simulator default)")
	fs.IntVar(&s.size.Payments, "payments", 0, "cap on the workload's payment requests (0: no cap)")
	fs.IntVar(&s.size.AccountsPerBank, "accounts", 0, "genesis customer accounts per bank (0: simulator default, 4)")
	fs.IntVar(&s.size.Banks, "banks", 0, "number of banks (0: default, 2)")
	fs.StringVar(&s.group, "group", world.GroupProfileName,
		"run actors in groups committed together: `mode` profile (as the profile draws; swarm groups on about half its seeds), on, or off")
}

// registerSeed adds --seed.
func (s *simFlags) registerSeed(fs *flag.FlagSet) {
	fs.Uint64Var(&s.seed, "seed", defaultSeed, "simulator `seed`")
}

// options converts the flags into world options.
func (s *simFlags) options() (world.Options, error) {
	set, err := world.ParseMutations(s.mutations)
	if err != nil {
		return world.Options{}, err
	}
	if s.liveness < 0 || s.faultPhase < 0 {
		return world.Options{}, fmt.Errorf("%w: durations must not be negative", errUsage)
	}
	group, err := world.ParseGroup(s.group)
	if err != nil {
		return world.Options{}, fmt.Errorf("%w: %w", errUsage, err)
	}
	o := world.Options{
		Seed:       s.seed,
		Profile:    s.profile,
		Mutations:  set,
		Liveness:   core.Duration(s.liveness.Nanoseconds()),
		FaultPhase: core.Duration(s.faultPhase.Nanoseconds()),
		Group:      group,
	}
	o.SetSize(s.size)
	return o, nil
}

// repro returns the command that reruns opts.
func repro(opts world.Options) string {
	parts := []string{"switchyard-sim run --seed", strconv.FormatUint(opts.Seed, 10)}
	profile := opts.Profile
	if profile == "" {
		profile = world.DefaultProfile
	}
	parts = append(parts, "--profile", profile)
	if names := world.MutationNames(opts.Mutations); names != "" {
		parts = append(parts, "--mutations", names)
	}
	if opts.Liveness != 0 {
		parts = append(parts, "--liveness", time.Duration(opts.Liveness).String())
	}
	if opts.FaultPhase != 0 {
		parts = append(parts, "--fault-phase", time.Duration(opts.FaultPhase).String())
	}
	if opts.Group != sim.GroupProfile {
		parts = append(parts, "--group", world.GroupName(opts.Group))
	}
	for _, f := range []struct {
		flag string
		v    int
	}{{"--payments", opts.Payments}, {"--accounts", opts.AccountsPerBank}, {"--banks", opts.Banks}} {
		if f.v != 0 {
			parts = append(parts, f.flag, strconv.Itoa(f.v))
		}
	}
	return strings.Join(parts, " ")
}

// hex64 formats a 64-bit value as 0x followed by 16 hex digits.
func hex64(v uint64) string { return fmt.Sprintf("0x%016x", v) }
