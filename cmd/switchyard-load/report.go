package main

import (
	"bytes"
	"fmt"
	"io"
	"time"
)

// Latency target from the build brief: p99 at concurrency 16.
const (
	targetConcurrency = 16
	targetP99         = 50 * time.Millisecond
)

// Percentiles reported, in parts per thousand.
const (
	p50 = 500
	p95 = 950
	p99 = 990
)

// report collects every measurement.
type report struct {
	opts       options
	loads      []loadResult
	storms     []stormResult
	roundTrips roundTripResult
}

func (r *report) write(out io.Writer) error {
	var b bytes.Buffer
	r.writeLoad(&b)
	r.writeRoundTrips(&b)
	r.writeStorms(&b)
	_, err := out.Write(b.Bytes())
	return err
}

func ms(d time.Duration) string { return fmt.Sprintf("%.1f ms", float64(d)/float64(time.Millisecond)) }

func (r *report) writeLoad(b *bytes.Buffer) {
	o := r.opts
	b.WriteString("## Server load\n\n")
	fmt.Fprintf(b, "Command: `switchyard-load -duration %s -identities %d` against `switchyard-server serve`.\n\n",
		o.duration, o.identities)
	b.WriteString("Each worker makes one payment at a time: `POST /v1/payments?wait=10` with scenario `none`, " +
		"timed from sending the request to reading the response, which arrives once the payment is terminal. " +
		"Payments per second counts completed payments over the level's wall time. " +
		"Requests come from many loopback addresses, one sandbox each, each kept below the server's default " +
		"per-address and per-key rate limits; \"Paced\" counts requests delayed because no client address " +
		"was free to send.\n\n")
	b.WriteString("| Concurrency | Completed | Payments/s | p50 | p95 | p99 | Failed | Paced |\n")
	b.WriteString("|---|---|---|---|---|---|---|---|\n")
	for _, l := range r.loads {
		fmt.Fprintf(b, "| %d | %d | %.1f | %s | %s | %s | %s | %d |\n", l.concurrency, len(l.latencies), l.perSecond(),
			ms(percentile(l.latencies, p50)), ms(percentile(l.latencies, p95)), ms(percentile(l.latencies, p99)),
			failureSummary(l.failures), l.waits)
	}
	b.WriteString("\n")
	for _, l := range r.loads {
		if l.concurrency != targetConcurrency {
			continue
		}
		got := percentile(l.latencies, p99)
		verdict := "met"
		if got > targetP99 || len(l.latencies) == 0 {
			verdict = "not met"
		}
		fmt.Fprintf(b, "Target p99 at concurrency %d: at most %s. Measured: %s (%s).\n\n",
			targetConcurrency, ms(targetP99), ms(got), verdict)
	}
}

func (r *report) writeRoundTrips(b *bytes.Buffer) {
	rt := r.roundTrips
	b.WriteString("## Database round trips per payment\n\n")
	b.WriteString("Method: the server is restarted with its database URL pointing at a TCP proxy in " +
		"`switchyard-load`. On every connection, data from the server followed by data from the client starts " +
		"one round trip, so a pipelined batch counts once and every statement or transaction command sent on its " +
		"own counts once. The count covers both pools (actor storage and the API's repository) and runs from " +
		"quiet database traffic before the first payment to quiet traffic after the last, so the read model's " +
		"writes are included. Payments are made one at a time, scenario `none`.\n\n")
	b.WriteString("| Payments completed | Failed | Round trips | Round trips per payment |\n|---|---|---|---|\n")
	fmt.Fprintf(b, "| %d | %s | %d | %.1f |\n\n", rt.payments, failureSummary(rt.failures), rt.roundTrips, rt.perPayment())
}

func (r *report) writeStorms(b *bytes.Buffer) {
	o := r.opts
	b.WriteString("## Retry storm\n\n")
	fmt.Fprintf(b, "%d clients, one sandbox each, each make %d payments of distinct amounts. Each payment gets "+
		"%d attempts with a client timeout drawn from %s to %s, often shorter than the payment takes; one request "+
		"in %d is sent twice at once. After the short attempts the client retries with a %s timeout until it "+
		"gets the payment's outcome, honouring Retry-After, for up to %d more requests. Once the server has settled, the payers' ledgers show how often each "+
		"payment was debited (reserved and not voided). Seed %d.\n\n",
		o.stormClients, o.stormPayments, o.stormAttempts, stormTimeoutMin, stormTimeoutMax, stormDupOneIn,
		requestTimeout, stormSettleTries, o.seed)
	b.WriteString("| Idempotency keys | Payments | Requests | Sent twice | Timeouts | 409 | 429 | Other errors | " +
		"Gave up | Debits | Duplicate debits | Never debited |\n")
	b.WriteString("|---|---|---|---|---|---|---|---|---|---|---|---|\n")
	for _, s := range r.storms {
		fmt.Fprintf(b, "| %s | %d | %d | %d | %d | %d | %d | %d | %d | %d | %d | %d |\n", s.policy, s.logical, s.sent,
			s.duplicateSends, s.timeouts, s.conflicts, s.limited, s.otherErrors, s.gaveUp, s.debited,
			s.duplicateDebits, s.missing)
	}
	b.WriteString("\nWithout reused keys every retry is a new payment, so duplicate debits are expected. " +
		"With one key per payment the server must debit each payment exactly once.\n\n")
}
