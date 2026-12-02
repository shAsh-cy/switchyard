package sim

import (
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// pingActor bounces every message back to its sender after committing one
// small batch, forever. The PSP serves pingBalls balls to the switch and the
// banks at start. It exercises the steady-state hot path: queue, network,
// clock, storage, stamping, and the monitor.
type pingActor struct {
	env   core.Env
	batch core.Batch
	out   core.Message
	val   [8]byte
}

const pingBalls = 16

func newPingActor(env core.Env) (core.Actor, error) { return &pingActor{env: env}, nil }

func (p *pingActor) Recover() error {
	if p.env.Node != core.NodePSP {
		return nil
	}
	for i := range pingBalls {
		to := core.NodeSwitch + core.NodeID(i%(p.env.Banks+1))
		p.out = core.Message{Kind: core.MsgStatus, From: p.env.Node, To: to, ID: core.MsgID(i + 1)}
		p.env.Net.Send(&p.out)
	}
	return nil
}

func (p *pingActor) Handle(m *core.Message) error {
	if m.Kind != core.MsgStatus {
		return nil
	}
	p.batch.Reset()
	p.val[0]++
	p.batch.Put(core.Key{Space: core.SpaceInbox, ID: uint64(m.ID)}, p.val[:])
	if err := p.env.Store.Update(&p.batch); err != nil {
		return err
	}
	p.out = *m
	p.out.From, p.out.To = m.To, m.From
	p.out.Txn++
	p.env.Net.Send(&p.out)
	if m.Txn%64 == 0 {
		p.env.Clock.Arm(core.Millisecond, core.Timer{Txn: m.Txn, Kind: core.TimerRetry})
	}
	return nil
}

func (p *pingActor) Fire(core.Timer) error { return nil }

func pingConfig(maxEvents uint64) *Config {
	return &Config{
		Seed:       1,
		Profile:    ProfileCalm,
		Roles:      Roles{PSP: newPingActor, Switch: newPingActor, Bank: newPingActor},
		Monitor:    quietMonitor{},
		FaultPhase: 1 << 62,
		MaxEvents:  maxEvents,
	}
}

func runPing(tb testing.TB, maxEvents uint64) Result {
	res, err := Run(pingConfig(maxEvents))
	if !errors.Is(err, ErrMaxEvents) {
		tb.Fatalf("Run: %v", err)
	}
	return res
}

// TestAllocationBudget pins the steady-state heap allocations per event in
// check mode. It compares a short and a long run so that setup cost cancels
// out; what remains is amortised growth of the write-ahead logs, the
// workload's request list, and the queue.
func TestAllocationBudget(t *testing.T) {
	if testing.Short() {
		t.Skip("long")
	}
	const short, long = 50_000, 550_000
	a := testing.AllocsPerRun(3, func() { runPing(t, short) })
	b := testing.AllocsPerRun(3, func() { runPing(t, long) })
	perEvent := (b - a) / float64(long-short)
	t.Logf("allocations: %.0f for %d events, %.0f for %d events, %.6f per steady-state event", a, short, b, long, perEvent)
	// Measured 0.000086 per event (43 allocations over 500,000 events, all
	// from slice doubling). The budget fails on any allocation that recurs
	// once per thousand events or more often.
	const budget = 0.001
	if perEvent > budget {
		t.Fatalf("%.6f allocations per event exceeds the budget of %g", perEvent, budget)
	}
}

// BenchmarkEventLoop measures steady-state events per second in check mode
// with ping-pong actors: one run of b.N events.
func BenchmarkEventLoop(b *testing.B) {
	b.ReportAllocs()
	start := time.Now()
	res := runPing(b, uint64(max(b.N, 1000)))
	elapsed := time.Since(start)
	b.ReportMetric(float64(res.Events)/elapsed.Seconds(), "events/s")
	b.ReportMetric(float64(res.End)/float64(core.Second)/elapsed.Seconds(), "sim-s/s")
}

// BenchmarkSeeds measures whole seeds per second with the fake payment
// actors under the swarm profile and the default 20 s fault phase.
func BenchmarkSeeds(b *testing.B) {
	b.ReportAllocs()
	var events uint64
	var simulated core.Time
	start := time.Now()
	for i := range b.N {
		c := baseConfig(uint64(i+1), ProfileSwarm, quietSettled{})
		c.FaultPhase = DefaultFaultPhase
		res, err := Run(c)
		if err != nil {
			b.Fatal(err)
		}
		events += res.Events
		simulated += res.End
	}
	elapsed := time.Since(start).Seconds()
	b.ReportMetric(float64(b.N)/elapsed, "seeds/s")
	b.ReportMetric(float64(events)/elapsed, "events/s")
	b.ReportMetric(float64(simulated)/float64(core.Second)/elapsed, "sim-s/s")
}

// quietSettled settles at once, so a seed ends right after healing.
type quietSettled struct{ quietMonitor }

func (quietSettled) Settled() bool { return true }

// TestParallelRunsShareNothing runs the same seeds concurrently and
// sequentially and requires identical results.
func TestParallelRunsShareNothing(t *testing.T) {
	const seeds = 8
	want := make([]Result, seeds)
	for i := range seeds {
		res, err := Run(baseConfig(uint64(i+1), ProfileSwarm, newFakeMonitor()))
		if err != nil {
			t.Fatal(err)
		}
		want[i] = res
	}
	got := make([]Result, seeds)
	var wg sync.WaitGroup
	for i := range seeds {
		wg.Add(1)
		go func() {
			defer wg.Done()
			got[i], _ = Run(baseConfig(uint64(i+1), ProfileSwarm, newFakeMonitor()))
		}()
	}
	wg.Wait()
	for i := range seeds {
		if got[i].Events != want[i].Events || got[i].StateHash != want[i].StateHash {
			t.Fatalf("seed %d differs when run in parallel", i+1)
		}
	}
}
