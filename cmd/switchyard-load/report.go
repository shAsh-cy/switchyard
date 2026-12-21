package main

import (
	"bytes"
	"fmt"
	"io"
	"slices"
	"time"
)

// Server targets (docs/STATUS.md).
const (
	// targetTerminalToResponse bounds the p50, at concurrency 1, of the
	// time from the switch's terminal commit to the HTTP response.
	targetTerminalToResponse = 5 * time.Millisecond
	// floorSlack is how far p50 at concurrency 1 may exceed the commit
	// floor.
	floorSlack = 10 * time.Millisecond
	// targetConcurrency and targetP99 bound p99 at concurrency 16.
	targetConcurrency = 16
	targetP99         = 100 * time.Millisecond
	// targetRoundTrips bounds the database round trips per payment.
	targetRoundTrips = 16
	// apiSequentialCommits are the durable commits of the API that a
	// payment waits for besides the actors': the idempotency record's
	// insert before the payment starts. The payment row is written while
	// the actors run, and the stored response and the read model while the
	// PSP commits the terminal status, so none of them adds to the path.
	apiSequentialCommits = 1
)

// Server-Timing stage that the terminal-to-response target reads.
const stageTerminalToResponse = "terminal-to-response"

// Percentiles reported, in parts per thousand.
const (
	p50 = 500
	p95 = 950
	p99 = 990
)

// report collects every measurement.
type report struct {
	opts       options
	loads      []levelResult
	storms     []stormResult
	roundTrips roundTripResult
}

func (r *report) write(out io.Writer) error {
	var b bytes.Buffer
	r.writeLoad(&b)
	r.writeStages(&b)
	r.writeRoundTrips(&b)
	r.writeTargets(&b)
	r.writeStorms(&b)
	_, err := out.Write(b.Bytes())
	return err
}

func ms(d time.Duration) string { return fmt.Sprintf("%.1f ms", float64(d)/float64(time.Millisecond)) }

func msf(v float64) string { return fmt.Sprintf("%.1f", v) }

func latencyAt(perMille int) func(loadResult) float64 {
	return func(r loadResult) float64 {
		return float64(percentile(r.latencies, perMille)) / float64(time.Millisecond)
	}
}

func (r *report) writeLoad(b *bytes.Buffer) {
	o := r.opts
	b.WriteString("## Server load\n\n")
	fmt.Fprintf(b, "Command: `switchyard-load -duration %s -warmup %s -runs %d -identities %d` against "+
		"`switchyard-server serve`.\n\n", o.duration, o.warmup, o.runs, o.identities)
	fmt.Fprintf(b, "Each worker makes one payment at a time: `POST /v1/payments?wait=10` with scenario `none`, "+
		"timed from sending the request to reading the response, which arrives once the payment is terminal. "+
		"Each concurrency level starts with a warm-up run of %s whose results are discarded, followed by %d "+
		"runs of %s on the same server. The table shows the run with the median p99 among them, with the "+
		"smallest and largest value of each column over the %d runs in brackets. Payments per second counts "+
		"completed payments over the run's wall time. Requests come from many loopback addresses, one sandbox "+
		"each, each kept below the server's default per-address and per-key rate limits; \"Paced\" counts "+
		"requests delayed because no client address was free to send. Completed, Failed, and Paced are totals "+
		"over the measured runs.\n\n", o.warmup, o.runs, o.duration, o.runs)
	b.WriteString("| Concurrency | Completed | Payments/s | p50 (ms) | p95 (ms) | p99 (ms) | Failed | Paced |\n")
	b.WriteString("|---|---|---|---|---|---|---|---|\n")
	for _, l := range r.loads {
		if len(l.runs) == 0 {
			continue
		}
		med := l.medianRun()
		fmt.Fprintf(b, "| %d | %d | %s | %s | %s | %s | %s | %d |\n", l.concurrency, l.completed(),
			withSpread(l, med, loadResult.perSecond), withSpread(l, med, latencyAt(p50)),
			withSpread(l, med, latencyAt(p95)), withSpread(l, med, latencyAt(p99)),
			failureSummary(l.failures()), l.waits())
	}
	b.WriteString("\n")
}

// withSpread formats f of the median run with its range over all runs.
func withSpread(l levelResult, med loadResult, f func(loadResult) float64) string {
	lo, hi := l.spread(f)
	return fmt.Sprintf("%s (%s to %s)", msf(f(med)), msf(lo), msf(hi))
}

func (r *report) writeStages(b *bytes.Buffer) {
	b.WriteString("## Stage breakdown\n\n")
	b.WriteString("The server measures each payment's stages with the monotonic clock and returns them in a " +
		"`Server-Timing` header (`SWITCHYARD_STAGE_TIMING=1`, set by `switchyard-load` only). Percentiles are " +
		"over every completed payment of the measured runs at each concurrency. API stages, in request order: " +
		"`auth` (API key and account checks), `cap` (payments per sandbox), `submit` (from handing ClientPay " +
		"to the PSP until its Pay leaves), `outcome` " +
		"(from the end of `submit` until the switch's decided status is observed and the response is built: " +
		"CREDIT_POSTED for a completed payment, ADR 0024), " +
		"`read-model` (waiting for the read model's write that holds the payment row and what the response " +
		"reports, ADR 0027), and `psp-confirm` (waiting for the PSP to commit the terminal status, which runs " +
		"alongside `read-model` and which the response waits for). Actor stages are summed over the payment's " +
		"steps up to the switch's deciding commit, and the PSP's after it: `<role>-queue` is the time its " +
		"messages waited in that role's mailboxes, `<role>-commit` the time in durable commits that held one " +
		"of its steps. The bank's debit commit and the switch's COMPLETED commit that follow the deciding " +
		"commit run alongside the response and are not counted. `terminal-to-response` runs from the end of " +
		"the switch's deciding commit to the response; `total` is the server's time for the request. The last " +
		"two rows count those durable actor commits per payment and give the duration of each.\n\n")
	b.WriteString("| Stage |")
	sep := "|---|"
	for _, l := range r.loads {
		fmt.Fprintf(b, " c%d p50 | c%d p95 | c%d p99 |", l.concurrency, l.concurrency, l.concurrency)
		sep += "---|---|---|"
	}
	b.WriteString("\n" + sep + "\n")
	pooled := make([]stageSamples, len(r.loads))
	for i, l := range r.loads {
		pooled[i] = l.pooled()
	}
	for _, name := range stageOrder(pooled) {
		fmt.Fprintf(b, "| `%s` (ms) |", name)
		for i := range pooled {
			v := pooled[i].sorted(name)
			fmt.Fprintf(b, " %s | %s | %s |", msOrDash(v, p50), msOrDash(v, p95), msOrDash(v, p99))
		}
		b.WriteString("\n")
	}
	b.WriteString("| actor commits per payment |")
	for i := range pooled {
		v := intsAsDurations(pooled[i].commits)
		fmt.Fprintf(b, " %s | %s | %s |", countOrDash(v, p50), countOrDash(v, p95), countOrDash(v, p99))
	}
	b.WriteString("\n| each actor commit (ms) |")
	for i := range pooled {
		v := pooled[i].sortedEach()
		fmt.Fprintf(b, " %s | %s | %s |", msOrDash(v, p50), msOrDash(v, p95), msOrDash(v, p99))
	}
	b.WriteString("\n\n")
}

// stageOrder lists every stage name in the order the server reported it.
func stageOrder(levels []stageSamples) []string {
	var out []string
	seen := map[string]bool{}
	for _, s := range levels {
		for _, name := range s.order {
			if !seen[name] {
				seen[name] = true
				out = append(out, name)
			}
		}
	}
	return out
}

func msOrDash(sorted []time.Duration, perMille int) string {
	if len(sorted) == 0 {
		return "-"
	}
	return msf(float64(percentile(sorted, perMille)) / float64(time.Millisecond))
}

func countOrDash(sorted []time.Duration, perMille int) string {
	if len(sorted) == 0 {
		return "-"
	}
	return fmt.Sprintf("%d", int64(percentile(sorted, perMille)))
}

// intsAsDurations sorts counts as durations so that percentile applies.
func intsAsDurations(v []int) []time.Duration {
	out := make([]time.Duration, 0, len(v))
	for _, n := range v {
		out = append(out, time.Duration(n))
	}
	slices.Sort(out)
	return out
}

func (r *report) writeRoundTrips(b *bytes.Buffer) {
	rt := r.roundTrips
	b.WriteString("## Database round trips per payment\n\n")
	b.WriteString("Method: the server is restarted with its database URL pointing at a TCP proxy in " +
		"`switchyard-load`. On every connection, data from the server followed by data from the client starts " +
		"one round trip, so a pipelined batch counts once and every statement or transaction command sent on its " +
		"own counts once. The count covers the server's one pool, actor storage and the API's read model alike, " +
		"and runs from " +
		"quiet database traffic before the first payment to quiet traffic after the last, so the read model's " +
		"writes are included. Payments are made one at a time, scenario `none`.\n\n")
	b.WriteString("| Payments completed | Failed | Round trips | Round trips per payment |\n|---|---|---|---|\n")
	fmt.Fprintf(b, "| %d | %s | %d | %.1f |\n\n", rt.payments, failureSummary(rt.failures), rt.roundTrips, rt.perPayment())
	if len(rt.reads) == 0 {
		return
	}
	b.WriteString("Reads after the payments, one at a time over the same sandboxes, with the API's key and " +
		"account caches warm. A read the server refuses with 429 (the sandboxes' addresses are over their request " +
		"budget) is sent again after its Retry-After and counted as paced, not failed:\n\n" +
		"| Request | Requests | Paced | Failed | Round trips | Round trips per request |\n" +
		"|---|---|---|---|---|---|\n")
	for _, r := range rt.reads {
		fmt.Fprintf(b, "| `%s` | %d | %d | %d | %d | %.1f |\n", r.path, r.requests, r.paced, r.failed, r.roundTrips,
			r.perRequest())
	}
	b.WriteString("\n")
}

// level returns the level with concurrency c, if measured.
func (r *report) level(c int) (levelResult, bool) {
	for _, l := range r.loads {
		if l.concurrency == c && len(l.runs) > 0 {
			return l, true
		}
	}
	return levelResult{}, false
}

// verdict names whether a target is met.
var verdict = map[bool]string{true: "met", false: "not met"}

func (r *report) writeTargets(b *bytes.Buffer) {
	b.WriteString("## Targets\n\n")
	if one, ok := r.level(1); ok {
		s := one.pooled()
		commits := s.medianCommits() + apiSequentialCommits
		update := percentile(s.sortedEach(), p50)
		floor := time.Duration(commits) * update
		fmt.Fprintf(b, "Commit floor at concurrency 1: %d sequential durable commits (the median of %d actor "+
			"commits per payment up to the PSP's commit of the outcome, plus %d of the API: the idempotency "+
			"record before the payment; the payment "+
			"row, the stored response, and the read model are written while actors commit) times the median "+
			"actor commit, %s, measured in the same runs: %s.\n\n",
			commits, s.medianCommits(), apiSequentialCommits, ms(update), ms(floor))
		b.WriteString("| Target | Limit | Measured | Verdict |\n|---|---|---|---|\n")
		tr := percentile(s.sorted(stageTerminalToResponse), p50)
		fmt.Fprintf(b, "| Switch deciding commit to response, p50 at concurrency 1 | %s | %s | %s |\n",
			ms(targetTerminalToResponse), ms(tr), verdict[tr <= targetTerminalToResponse && tr > 0])
		got := percentile(one.medianRun().latencies, p50)
		fmt.Fprintf(b, "| p50 at concurrency 1 (median run) | commit floor + %s = %s | %s | %s |\n",
			ms(floorSlack), ms(floor+floorSlack), ms(got), verdict[got <= floor+floorSlack && floor > 0])
	} else {
		b.WriteString("| Target | Limit | Measured | Verdict |\n|---|---|---|---|\n")
	}
	missedP99 := false
	if l, ok := r.level(targetConcurrency); ok {
		got := percentile(l.medianRun().latencies, p99)
		missedP99 = got > targetP99
		fmt.Fprintf(b, "| p99 at concurrency %d (median run) | %s | %s | %s |\n",
			targetConcurrency, ms(targetP99), ms(got), verdict[!missedP99])
	}
	per := r.roundTrips.perPayment()
	fmt.Fprintf(b, "| Database round trips per payment | %d | %.1f | %s |\n\n",
		targetRoundTrips, per, verdict[per > 0 && per <= targetRoundTrips])
	if missedP99 {
		r.writeP99Reason(b)
	}
}

// writeP99Reason states what the tail latency followed in these runs: the
// time of one durable actor commit, at concurrency 1 and at the target's.
// The target is reported as missed, not retuned to be met.
func (r *report) writeP99Reason(b *bytes.Buffer) {
	one, okOne := r.level(1)
	at, okAt := r.level(targetConcurrency)
	if !okOne || !okAt {
		return
	}
	c1, cAt := one.pooled(), at.pooled()
	fmt.Fprintf(b, "The p99 at concurrency %d is not met in these runs. A payment's response waits for its "+
		"sequential durable commits, and the median actor commit took %s at concurrency 1 and %s at "+
		"concurrency %d, so the tail follows how fast this machine's disk commits under load. "+
		"docs/STATUS.md (Server targets) records the comparison runs.\n\n",
		targetConcurrency, ms(percentile(c1.sortedEach(), p50)), ms(percentile(cAt.sortedEach(), p50)),
		targetConcurrency)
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
