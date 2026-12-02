package main

import (
	"time"

	"github.com/shAsh-cy/switchyard/cmd/internal/world"
)

// defaultBenchDuration is the wall-clock budget of bench.
const defaultBenchDuration = 10 * time.Second

// benchSummary reports simulator throughput. Rates are per wall-clock
// second over the whole run.
type benchSummary struct {
	Profile             string  `json:"profile"`
	Mutations           string  `json:"mutations"`
	Workers             int     `json:"workers"`
	Seeds               uint64  `json:"seeds"`
	Events              uint64  `json:"events"`
	VirtualSeconds      float64 `json:"virtualSeconds"`
	WallSeconds         float64 `json:"wallSeconds"`
	EventsPerSecond     float64 `json:"eventsPerSecond"`
	SeedsPerSecond      float64 `json:"seedsPerSecond"`
	SeedsPerSecondCore  float64 `json:"seedsPerSecondPerCore"`
	VirtualPerWall      float64 `json:"virtualSecondsPerWallSecond"`
	Violations          uint64  `json:"violations"`
	FirstViolationSeed  uint64  `json:"firstViolationSeed,omitempty"`
	FirstViolationRepro string  `json:"firstViolationRepro,omitempty"`
}

func (b *benchSummary) violated() bool { return b.Violations > 0 }

func (b *benchSummary) print(w *textWriter) {
	w.printf("bench: %d workers, %.1f s wall, profile %s\n", b.Workers, b.WallSeconds, b.Profile)
	w.printf("  seeds                         %d\n", b.Seeds)
	w.printf("  events                        %d\n", b.Events)
	w.printf("  simulated seconds             %.1f\n", b.VirtualSeconds)
	w.printf("  events per second             %.0f\n", b.EventsPerSecond)
	w.printf("  seeds per second              %.2f\n", b.SeedsPerSecond)
	w.printf("  seeds per second per core     %.2f\n", b.SeedsPerSecondCore)
	w.printf("  simulated s per wall s        %.1f\n", b.VirtualPerWall)
	if b.Violations > 0 {
		w.printf("VIOLATIONS: %d; lowest seed %d; reproduce: %s\n",
			b.Violations, b.FirstViolationSeed, b.FirstViolationRepro)
	}
}

func cmdBench(args []string, e *env) int {
	fs := newFlagSet("bench", "Run consecutive seeds in check mode on parallel workers for --duration and\n"+
		"report throughput. Every violation is counted; any violation exits with code 1.", e)
	var p parallelFlags
	p.register(fs, defaultBenchDuration)
	if code, ok := parse(fs, args, e); !ok {
		return code
	}
	cfg, err := p.config(0)
	if err != nil {
		return fail(e, "bench", err)
	}
	out := runSearch(cfg)
	if out.err != nil {
		return fail(e, "bench", out.err)
	}
	wall := out.wall.Seconds()
	virtual := time.Duration(out.stats.virtual).Seconds()
	b := benchSummary{
		Profile: cfg.base.Profile, Mutations: world.MutationNames(cfg.base.Mutations), Workers: cfg.workers,
		Seeds: out.stats.seeds, Events: out.stats.events, VirtualSeconds: virtual, WallSeconds: wall,
		EventsPerSecond: float64(out.stats.events) / wall, SeedsPerSecond: float64(out.stats.seeds) / wall,
		SeedsPerSecondCore: float64(out.stats.seeds) / wall / float64(cfg.workers),
		VirtualPerWall:     virtual / wall, Violations: out.stats.violations,
	}
	if out.found {
		opts := cfg.base
		opts.Seed = out.seed
		b.FirstViolationSeed, b.FirstViolationRepro = out.seed, repro(opts)
	}
	return finish(e, "bench", p.format, &b)
}
