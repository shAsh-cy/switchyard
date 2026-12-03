package world

import (
	"fmt"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/sim"
)

// HuntSlice is one bounded piece of a seed search: it runs the seeds Start,
// Start+Step, Start+2*Step, and so on in check mode. Callers that search in
// parallel give each worker a different Start and the same Step, so that the
// workers cover disjoint seeds.
type HuntSlice struct {
	// Base selects the world. Its Seed and Mode are ignored.
	Base Options
	// Start is the first seed of the slice.
	Start uint64
	// Step is the distance between consecutive seeds. It must not be zero.
	Step uint64
	// MaxSeeds bounds the seeds run in this slice (no bound when zero).
	MaxSeeds uint64
	// More is asked after each seed whether to run another. At least one
	// seed runs. Nil runs until MaxSeeds or a violation.
	More func() bool
}

// HuntResult is the outcome of one HuntSlice.
type HuntResult struct {
	// SeedsTried counts the seeds run, including a violating one.
	SeedsTried uint64
	// Events counts the events of every seed run.
	Events uint64
	// NextSeed is the seed the next slice of the same search starts at.
	NextSeed uint64
	// Found reports a violation at Seed.
	Found bool
	// Seed is the violating seed when Found.
	Seed uint64
	// Violation is the first violation of Seed when Found.
	Violation core.Violation
}

// Hunt runs one slice of a search and stops at the first violation. A seed
// that the simulator cannot run (for example one that exceeds the event
// limit) ends the slice with an error that names the seed.
func Hunt(s HuntSlice) (HuntResult, error) {
	if s.Step == 0 {
		return HuntResult{}, fmt.Errorf("hunt step 0: %w", ErrOptions)
	}
	opts := s.Base
	opts.Mode = sim.ModeCheck
	r := HuntResult{NextSeed: s.Start}
	for {
		opts.Seed = r.NextSeed
		out, err := Run(opts)
		if err != nil {
			return r, err
		}
		r.SeedsTried++
		r.Events += out.Result.Events
		r.NextSeed += s.Step
		if v := out.Result.Violation; v != nil {
			r.Found, r.Seed, r.Violation = true, opts.Seed, *v
			return r, nil
		}
		if s.MaxSeeds != 0 && r.SeedsTried >= s.MaxSeeds {
			return r, nil
		}
		if s.More != nil && !s.More() {
			return r, nil
		}
	}
}
