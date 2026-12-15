package main

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"time"
)

// roundTripResult is the database round trips of sequential payments,
// and of the reads that follow them.
type roundTripResult struct {
	payments   int
	failures   map[string]int
	roundTrips int64
	reads      []readRoundTrips
}

// readRoundTrips is the database round trips of one kind of read, made
// requests times one at a time after the payments. Each identity has
// made one payment and read its accounts once before, so the API's key
// and account caches are warm, as for a client polling its sandbox.
type readRoundTrips struct {
	path     string
	requests int
	// paced counts the times the server refused a read with 429 and the
	// read was sent again after its Retry-After.
	paced      int
	failed     int
	roundTrips int64
}

// perRequest is the mean round trips per successful read.
func (r readRoundTrips) perRequest() float64 {
	if r.requests == r.failed {
		return 0
	}
	return float64(r.roundTrips) / float64(r.requests-r.failed)
}

// roundTripIdentities is the number of sandboxes the sequential payments
// rotate through, enough that pacing never delays them.
const roundTripIdentities = 8

// measureRoundTrips restarts the server behind a round-trip counting proxy
// and makes o.roundTrips payments one at a time. It counts the round trips
// from the moment the database traffic is quiet before the first payment
// until it is quiet again after the last, so the read model's writes for
// the last payment are included.
func measureRoundTrips(ctx context.Context, o options, logw io.Writer) (roundTripResult, error) {
	r := roundTripResult{failures: map[string]int{}}
	target, err := databaseHost(o.databaseURL)
	if err != nil {
		return r, err
	}
	proxy, err := startProxy(target)
	if err != nil {
		return r, err
	}
	defer proxy.close()
	proxied, err := withHost(o.databaseURL, proxy.addr())
	if err != nil {
		return r, err
	}
	srv, err := startServer(ctx, o.server, proxied, logw)
	if err != nil {
		return r, err
	}
	defer srv.stop()
	ids, err := newIdentities(ctx, srv.base, blockRoundTrips, roundTripIdentities)
	if err != nil {
		return r, err
	}
	pool := newIdentityPool(ids)
	if err := proxy.awaitQuiet(ctx); err != nil {
		return r, err
	}
	before := proxy.count()
	for n := range o.roundTrips {
		id, err := pool.take(ctx)
		if err != nil {
			return r, err
		}
		start := time.Now()
		outcome, _ := id.pay(ctx, fmt.Sprintf("rt-%d", n), paymentBody(id.accounts[0], id.accounts[accountsApart], 1))
		pool.put(id, start)
		if outcome == "COMPLETED" {
			r.payments++
		} else {
			r.failures[outcome]++
		}
	}
	if err := proxy.awaitQuiet(ctx); err != nil {
		return r, err
	}
	r.roundTrips = proxy.count() - before
	r.reads, err = measureReads(ctx, proxy, ids, int(o.roundTrips))
	return r, err
}

// measureReads counts the round trips of n reads of each kind, one at a
// time, rotating through ids: the payment the identity made last, one of
// its accounts with its ledger, and the list of its accounts.
func measureReads(ctx context.Context, proxy *roundTripProxy, ids []*identity, n int) ([]readRoundTrips, error) {
	paths := []func(id *identity) string{
		func(id *identity) string { return "/v1/payments/" + id.lastPayment },
		func(id *identity) string { return "/v1/accounts/" + id.accounts[0] },
		func(*identity) string { return "/v1/accounts" },
	}
	names := []string{"GET /v1/payments/{id}", "GET /v1/accounts/{id}", "GET /v1/accounts"}
	// Warm the caches: each key once, each account once.
	for _, id := range ids {
		for _, p := range paths[1:] {
			if _, _, err := id.do(ctx, http.MethodGet, p(id), nil, nil, requestTimeout); err != nil {
				return nil, err
			}
		}
	}
	out := make([]readRoundTrips, 0, len(paths))
	for k, path := range paths {
		if err := proxy.awaitQuiet(ctx); err != nil {
			return nil, err
		}
		r := readRoundTrips{path: names[k], requests: n}
		before := proxy.count()
		r.failed, r.paced = readAll(ctx, ids, n, path)
		if err := proxy.awaitQuiet(ctx); err != nil {
			return nil, err
		}
		r.roundTrips = proxy.count() - before
		out = append(out, r)
	}
	return out, nil
}

// perPayment is the mean round trips per completed payment.
func (r roundTripResult) perPayment() float64 {
	if r.payments == 0 {
		return 0
	}
	return float64(r.roundTrips) / float64(r.payments)
}

// maxReadWaits bounds how many times one read is sent again after a 429.
const maxReadWaits = 30

// readAll makes n GET requests of path, rotating through ids, and returns
// how many failed and how many times a read was paced. A read the server
// refuses with 429, because the few sandboxes it rotates through have
// used up their address's request budget, is sent again after the
// response's Retry-After (1 s if it has none), as a polling client would.
func readAll(ctx context.Context, ids []*identity, n int, path func(id *identity) string) (failed, paced int) {
	for i := range n {
		id := ids[i%len(ids)]
		for waits := 0; ; waits++ {
			r, err := id.send(ctx, http.MethodGet, path(id), nil, nil, requestTimeout)
			if err != nil || r.status != http.StatusTooManyRequests || waits == maxReadWaits {
				if err != nil || r.status != http.StatusOK {
					failed++
				}
				break
			}
			paced++
			wait := max(r.retryAfter, time.Second)
			select {
			case <-ctx.Done():
				return failed + 1, paced
			case <-time.After(wait):
			}
		}
	}
	return failed, paced
}
