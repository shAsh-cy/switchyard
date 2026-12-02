package main

import (
	"math"
	"sync"
	"sync/atomic"
	"time"

	"github.com/shAsh-cy/switchyard/cmd/internal/world"
	"github.com/shAsh-cy/switchyard/internal/core"
)

// searchConfig describes a parallel run over consecutive seeds.
type searchConfig struct {
	base     world.Options
	start    uint64
	count    uint64        // seeds to run; 0 means until the deadline
	duration time.Duration // wall-clock budget; 0 means until count
	workers  int
	// haltOnViolation stops at the lowest violating seed. Without it every
	// seed runs and violations are only counted (bench).
	haltOnViolation bool
}

// searchStats accumulates what the runs did.
type searchStats struct {
	seeds      uint64
	events     uint64
	virtual    core.Duration
	violations uint64
}

func (s *searchStats) add(o searchStats) {
	s.seeds += o.seeds
	s.events += o.events
	s.virtual += o.virtual
	s.violations += o.violations
}

// searchOutcome is the result of a search.
type searchOutcome struct {
	stats searchStats
	wall  time.Duration
	// found is true when a violation was found; seed and violation describe
	// the lowest violating seed among those run.
	found     bool
	seed      uint64
	violation core.Violation
	err       error
}

// searcher runs share-nothing workers. Worker w runs seeds start+w,
// start+w+workers, and so on, so the workers cover disjoint seeds. Once a
// violation is found at seed s, workers skip seeds above s, so with --count
// the reported seed is the lowest violating seed in the range regardless of
// scheduling.
type searcher struct {
	cfg      searchConfig
	deadline time.Time
	best     atomic.Uint64
	failed   atomic.Bool
	mu       sync.Mutex
	out      searchOutcome
}

func runSearch(cfg searchConfig) searchOutcome {
	s := &searcher{cfg: cfg}
	s.best.Store(math.MaxUint64)
	began := time.Now()
	if cfg.duration > 0 {
		s.deadline = began.Add(cfg.duration)
	}
	var wg sync.WaitGroup
	for w := 0; w < cfg.workers; w++ {
		wg.Add(1)
		go func(w int) {
			defer wg.Done()
			s.work(uint64(w))
		}(w)
	}
	wg.Wait()
	s.out.wall = time.Since(began)
	return s.out
}

func (s *searcher) work(w uint64) {
	var local searchStats
	defer s.merge(&local)
	step := uint64(s.cfg.workers)
	for i := w; s.cfg.count == 0 || i < s.cfg.count; i += step {
		seed := s.cfg.start + i
		if s.stop(seed) {
			return
		}
		opts := s.cfg.base
		opts.Seed = seed
		out, err := world.Run(opts)
		if err != nil {
			s.fail(err)
			return
		}
		res := out.Result
		local.add(searchStats{seeds: 1, events: res.Events, virtual: core.Duration(res.End)})
		if v := res.Violation; v != nil {
			local.violations++
			s.found(seed, v)
		}
	}
}

// stop reports whether a worker should not run seed.
func (s *searcher) stop(seed uint64) bool {
	if s.failed.Load() {
		return true
	}
	if s.cfg.haltOnViolation && seed >= s.best.Load() {
		return true
	}
	return !s.deadline.IsZero() && time.Now().After(s.deadline)
}

func (s *searcher) found(seed uint64, v *core.Violation) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.out.found || seed < s.out.seed {
		s.out.found, s.out.seed, s.out.violation = true, seed, *v
		s.best.Store(seed)
	}
}

func (s *searcher) fail(err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.out.err == nil {
		s.out.err = err
	}
	s.failed.Store(true)
}

func (s *searcher) merge(local *searchStats) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.out.stats.add(*local)
}
