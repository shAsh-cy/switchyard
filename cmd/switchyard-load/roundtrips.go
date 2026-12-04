package main

import (
	"context"
	"fmt"
	"io"
	"time"
)

// roundTripResult is the database round trips of sequential payments.
type roundTripResult struct {
	payments   int
	failures   map[string]int
	roundTrips int64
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
	return r, nil
}

// perPayment is the mean round trips per completed payment.
func (r roundTripResult) perPayment() float64 {
	if r.payments == 0 {
		return 0
	}
	return float64(r.roundTrips) / float64(r.payments)
}
