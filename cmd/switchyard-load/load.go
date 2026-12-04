package main

import (
	"cmp"
	"context"
	"fmt"
	"maps"
	"slices"
	"sync"
	"time"
)

// loadResult is one closed-loop load run.
type loadResult struct {
	concurrency int
	elapsed     time.Duration
	// latencies of the payments that completed, in ascending order.
	latencies []time.Duration
	// failures counts every other outcome by description.
	failures map[string]int
	// waits counts requests delayed because no identity could send yet.
	waits int64
	// stages are the server's breakdowns of the completed payments.
	stages stageSamples
}

// perSecond is the completed payments per second.
func (r loadResult) perSecond() float64 {
	if r.elapsed <= 0 {
		return 0
	}
	return float64(len(r.latencies)) / r.elapsed.Seconds()
}

// levelResult is every measured run at one concurrency. A warm-up run
// before them is discarded.
type levelResult struct {
	concurrency int
	runs        []loadResult
}

// runLevel runs a warm-up of warmup, then runs runs of duration each.
func runLevel(ctx context.Context, pool *identityPool, concurrency int, warmup, duration time.Duration,
	runs int) levelResult {
	if warmup > 0 {
		runLoad(ctx, pool, concurrency, warmup)
	}
	l := levelResult{concurrency: concurrency}
	for range runs {
		l.runs = append(l.runs, runLoad(ctx, pool, concurrency, duration))
	}
	return l
}

// medianRun returns the run with the median p99 (the lower median for an
// even number of runs).
func (l levelResult) medianRun() loadResult {
	byP99 := slices.Clone(l.runs)
	slices.SortStableFunc(byP99, func(a, b loadResult) int {
		return cmp.Compare(percentile(a.latencies, p99), percentile(b.latencies, p99))
	})
	return byP99[(len(byP99)-1)/2]
}

// spread returns the smallest and largest value of f over the runs.
func (l levelResult) spread(f func(loadResult) float64) (float64, float64) {
	lo, hi := f(l.runs[0]), f(l.runs[0])
	for _, r := range l.runs[1:] {
		lo, hi = min(lo, f(r)), max(hi, f(r))
	}
	return lo, hi
}

// pooled returns the stage samples of every run together.
func (l levelResult) pooled() stageSamples {
	s := newStageSamples()
	for i := range l.runs {
		s.merge(&l.runs[i].stages)
	}
	return s
}

// completed sums the completed payments over the runs.
func (l levelResult) completed() int {
	n := 0
	for _, r := range l.runs {
		n += len(r.latencies)
	}
	return n
}

// failures sums the failures over the runs.
func (l levelResult) failures() map[string]int {
	f := map[string]int{}
	for _, r := range l.runs {
		for k, v := range r.failures {
			f[k] += v
		}
	}
	return f
}

// waits sums the paced requests over the runs.
func (l levelResult) waits() int64 {
	var n int64
	for _, r := range l.runs {
		n += r.waits
	}
	return n
}

// workerResult is what one load worker saw.
type workerResult struct {
	latencies []time.Duration
	failures  map[string]int
	stages    stageSamples
}

// runLoad runs concurrency workers for duration. Each makes one payment at
// a time: POST /v1/payments?wait=10, timed from send to response.
func runLoad(ctx context.Context, pool *identityPool, concurrency int, duration time.Duration) loadResult {
	waits := pool.waits.Load()
	start := time.Now()
	stop := start.Add(duration)
	results := make([]workerResult, concurrency)
	var wg sync.WaitGroup
	for w := range concurrency {
		wg.Go(func() { results[w] = loadWorker(ctx, pool, w, stop) })
	}
	wg.Wait()
	r := loadResult{concurrency: concurrency, elapsed: time.Since(start), failures: map[string]int{},
		waits: pool.waits.Load() - waits, stages: newStageSamples()}
	for i := range results {
		wr := &results[i]
		r.latencies = append(r.latencies, wr.latencies...)
		for k, v := range wr.failures {
			r.failures[k] += v
		}
		r.stages.merge(&wr.stages)
	}
	slices.Sort(r.latencies)
	return r
}

// accountsApart picks a payee in another bank: the sandbox seeds two
// accounts per bank, bank by bank.
const accountsApart = 3

func loadWorker(ctx context.Context, pool *identityPool, worker int, stop time.Time) workerResult {
	r := workerResult{failures: map[string]int{}, stages: newStageSamples()}
	for n := 0; time.Now().Before(stop) && ctx.Err() == nil; n++ {
		id, err := pool.take(ctx)
		if err != nil {
			r.failures[err.Error()]++
			return r
		}
		payer := id.accounts[n%len(id.accounts)]
		payee := id.accounts[(n+accountsApart)%len(id.accounts)]
		key := fmt.Sprintf("load-%d-%d", worker, id.uses) // unique per sandbox: uses only grows
		start := time.Now()
		outcome, timing := id.pay(ctx, key, paymentBody(payer, payee, 1))
		lat := time.Since(start)
		pool.put(id, start)
		if outcome == "COMPLETED" {
			r.latencies = append(r.latencies, lat)
			r.stages.add(timing)
		} else {
			r.failures[outcome]++
		}
	}
	return r
}

// perMilleScale is one in parts per thousand.
const perMilleScale = 1000

// percentile returns the nearest-rank percentile, in parts per thousand,
// of ascending values, or 0 for none.
func percentile(sorted []time.Duration, perMille int) time.Duration {
	if len(sorted) == 0 {
		return 0
	}
	rank := (len(sorted)*perMille + perMilleScale - 1) / perMilleScale
	return sorted[max(rank, 1)-1]
}

// failureSummary lists failures in a stable order.
func failureSummary(f map[string]int) string {
	if len(f) == 0 {
		return "none"
	}
	s := ""
	for _, k := range slices.Sorted(maps.Keys(f)) {
		if s != "" {
			s += ", "
		}
		s += fmt.Sprintf("%d %s", f[k], k)
	}
	return s
}
