package main

import (
	"flag"
	"fmt"
	"runtime"
	"time"

	"github.com/shAsh-cy/switchyard/cmd/internal/world"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/trace"
)

// searchSummary is the result of a search, for humans and for --json.
type searchSummary struct {
	Start         uint64           `json:"start"`
	Profile       string           `json:"profile"`
	Mutations     string           `json:"mutations"`
	Workers       int              `json:"workers"`
	Seeds         uint64           `json:"seeds"`
	Events        uint64           `json:"events"`
	VirtualTimeNs int64            `json:"virtualTimeNs"`
	WallTimeNs    int64            `json:"wallTimeNs"`
	Violation     *violationReport `json:"violation"`
}

func (s *searchSummary) violated() bool { return s.Violation != nil }

func (s *searchSummary) print(w *textWriter) {
	w.printf("searched %d seeds from %d with %d workers in %s: %d events, %s virtual time\n",
		s.Seeds, s.Start, s.Workers, time.Duration(s.WallTimeNs).Round(time.Millisecond), s.Events,
		trace.FormatTime(core.Time(s.VirtualTimeNs)))
	if s.Violation == nil {
		w.printf("no violation\n")
		return
	}
	s.Violation.print(w)
	// scripts/soak.sh reads the failing seed from this line.
	w.printf("seed=%d\n", s.Violation.Seed)
}

// parallelFlags are the flags shared by search and bench.
type parallelFlags struct {
	sim      simFlags
	start    uint64
	duration time.Duration
	workers  int
	format   outputFormat
}

func (p *parallelFlags) register(fs *flag.FlagSet, defaultDuration time.Duration) {
	p.sim.register(fs)
	fs.Uint64Var(&p.start, "start", defaultSeed, "first `seed`")
	fs.DurationVar(&p.duration, "duration", defaultDuration, "wall-clock budget (0: no limit)")
	fs.IntVar(&p.workers, "workers", runtime.NumCPU(), "number of parallel workers")
	registerJSON(fs, &p.format)
}

// config validates the flags and returns the search configuration.
func (p *parallelFlags) config(count uint64) (searchConfig, error) {
	if p.workers < 1 {
		return searchConfig{}, fmt.Errorf("%w: --workers must be at least 1", errUsage)
	}
	if p.duration < 0 {
		return searchConfig{}, fmt.Errorf("%w: --duration must not be negative", errUsage)
	}
	if count == 0 && p.duration == 0 {
		return searchConfig{}, fmt.Errorf("%w: give --count or --duration", errUsage)
	}
	base, err := p.sim.options()
	if err != nil {
		return searchConfig{}, err
	}
	return searchConfig{base: base, start: p.start, count: count, duration: p.duration, workers: p.workers}, nil
}

func cmdSearch(args []string, e *env) int {
	fs := newFlagSet("search", "Run consecutive seeds in check mode on parallel workers until the first violation.\n"+
		"A violation is confirmed by rerunning its seed in record mode.", e)
	var p parallelFlags
	p.register(fs, 0)
	count := fs.Uint64("count", 0, "number of seeds to run (0: until --duration)")
	if code, ok := parse(fs, args, e); !ok {
		return code
	}
	cfg, err := p.config(*count)
	if err != nil {
		return fail(e, "search", err)
	}
	cfg.haltOnViolation = true
	out := runSearch(cfg)
	if out.err != nil {
		return fail(e, "search", out.err)
	}
	summary := searchSummary{
		Start: cfg.start, Profile: cfg.base.Profile, Mutations: world.MutationNames(cfg.base.Mutations),
		Workers: cfg.workers, Seeds: out.stats.seeds, Events: out.stats.events,
		VirtualTimeNs: int64(out.stats.virtual), WallTimeNs: int64(out.wall),
	}
	if out.found {
		opts := cfg.base
		opts.Seed = out.seed
		summary.Violation = investigate(opts, &out.violation, nil)
	}
	return finish(e, "search", p.format, &summary)
}
