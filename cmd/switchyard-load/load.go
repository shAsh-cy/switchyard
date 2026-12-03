package main

import (
	"context"
	"fmt"
	"maps"
	"slices"
	"sync"
	"time"
)

// loadResult is one closed-loop load level.
type loadResult struct {
	concurrency int
	elapsed     time.Duration
	// latencies of the payments that completed, in ascending order.
	latencies []time.Duration
	// failures counts every other outcome by description.
	failures map[string]int
	// waits counts requests delayed because no identity could send yet.
	waits int64
}

// perSecond is the completed payments per second.
func (r loadResult) perSecond() float64 {
	if r.elapsed <= 0 {
		return 0
	}
	return float64(len(r.latencies)) / r.elapsed.Seconds()
}

// workerResult is what one load worker saw.
type workerResult struct {
	latencies []time.Duration
	failures  map[string]int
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
		waits: pool.waits.Load() - waits}
	for _, wr := range results {
		r.latencies = append(r.latencies, wr.latencies...)
		for k, v := range wr.failures {
			r.failures[k] += v
		}
	}
	slices.Sort(r.latencies)
	return r
}

// accountsApart picks a payee in another bank: the sandbox seeds two
// accounts per bank, bank by bank.
const accountsApart = 3

func loadWorker(ctx context.Context, pool *identityPool, worker int, stop time.Time) workerResult {
	r := workerResult{failures: map[string]int{}}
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
		outcome := id.pay(ctx, key, paymentBody(payer, payee, 1))
		lat := time.Since(start)
		pool.put(id, start)
		if outcome == "COMPLETED" {
			r.latencies = append(r.latencies, lat)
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
