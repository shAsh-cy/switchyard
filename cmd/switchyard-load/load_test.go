package main

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net"
	"strings"
	"testing"
	"time"
)

func TestPercentileNearestRank(t *testing.T) {
	var v []time.Duration
	for i := 1; i <= 100; i++ {
		v = append(v, time.Duration(i))
	}
	for _, c := range []struct {
		perMille int
		want     time.Duration
	}{{500, 50}, {950, 95}, {990, 99}, {1000, 100}, {0, 1}} {
		if got := percentile(v, c.perMille); got != c.want {
			t.Errorf("percentile(%d) = %d, want %d", c.perMille, got, c.want)
		}
	}
	if percentile(nil, p99) != 0 || percentile(v[:1], p99) != 1 {
		t.Fatal("percentile of short inputs")
	}
}

func TestLoopbackIP(t *testing.T) {
	if got := loopbackIP(blockLoad, 0).String(); got != "127.1.0.1" {
		t.Fatalf("first address = %s", got)
	}
	if got := loopbackIP(blockStormReuse, hostsPerOctet+1).String(); got != "127.3.1.2" {
		t.Fatalf("address = %s", got)
	}
}

func TestStormCountsDebitsByAmount(t *testing.T) {
	var r stormResult
	r.count(map[int64]int{stormAmountBase: 1, stormAmountBase + 1: 3, stormAmountBase + 9: 2}, 3)
	if r.debited != 4 || r.duplicateDebits != 2 || r.missing != 1 {
		t.Fatalf("result = %+v", r)
	}
}

func TestRequestKeys(t *testing.T) {
	reuse := &stormClient{policy: reuseKeys}
	fresh := &stormClient{policy: freshKeys}
	if reuse.requestKey("storm-3-0", 1) != "storm-3" || reuse.requestKey("storm-3-7", 0) != "storm-3" {
		t.Fatal("reused keys differ between attempts or copies")
	}
	if fresh.requestKey("storm-3-0", 0) == fresh.requestKey("storm-3-0", 1) {
		t.Fatal("fresh keys repeat within an attempt")
	}
}

func TestDatabaseURLRewrite(t *testing.T) {
	host, err := databaseHost("postgres://u@127.0.0.1/db?sslmode=disable")
	if err != nil || host != "127.0.0.1:5432" {
		t.Fatalf("host = %q, %v", host, err)
	}
	if _, err := databaseHost("postgres:///db?host=/tmp"); err == nil {
		t.Fatal("socket URL accepted")
	}
	u, err := withHost("postgres://u@127.0.0.1:5432/db?sslmode=disable", "127.0.0.1:9")
	if err != nil || u != "postgres://u@127.0.0.1:9/db?sslmode=disable" {
		t.Fatalf("rewritten = %q, %v", u, err)
	}
}

func TestParseFlags(t *testing.T) {
	getenv := func(string) string { return "postgres://h/db" }
	o, err := parseFlags([]string{"-server", "bin", "-concurrency", "2, 3"}, getenv, io.Discard)
	if err != nil || len(o.concurrency) != 2 || o.concurrency[1] != 3 || o.databaseURL != "postgres://h/db" {
		t.Fatalf("options = %+v, %v", o, err)
	}
	for _, args := range [][]string{{}, {"-server", "b", "-concurrency", "0"}, {"-server", "b", "-identities", "0"}} {
		if _, err := parseFlags(args, getenv, io.Discard); err == nil {
			t.Errorf("%v accepted", args)
		}
	}
	if code := run([]string{"-server", "b", "-concurrency", "x"}, getenv, io.Discard, io.Discard); code != exitUsage {
		t.Fatalf("exit = %d", code)
	}
}

func TestDescribe(t *testing.T) {
	if got := describe(200, []byte(`{"id":"txn_1","status":"COMPLETED"}`), nil); got != "COMPLETED" {
		t.Fatal(got)
	}
	if got := describe(429, []byte(`{"code":"rate_limited"}`), nil); got != "HTTP 429 rate_limited" {
		t.Fatal(got)
	}
	if got := describe(0, nil, context.DeadlineExceeded); got != "client timeout" {
		t.Fatal(got)
	}
	if got := describe(0, nil, errors.New("reset")); got != "transport error" {
		t.Fatal(got)
	}
}

// TestProxyCountsRoundTrips relays requests to a server that answers each
// line with itself: one round trip per request, however many writes the
// request takes. The connections are in-memory pipes.
func TestProxyCountsRoundTrips(t *testing.T) {
	serverEnd, dbEnd := net.Pipe()
	go echoLines(dbEnd)
	p := &roundTripProxy{dial: func() (net.Conn, error) { return serverEnd, nil }}
	c, proxyEnd := net.Pipe()
	done := make(chan struct{})
	go func() {
		p.forward(proxyEnd)
		close(done)
	}()
	buf := make([]byte, 64)
	for i := range 3 {
		for _, part := range []string{"ping", "\n"} {
			if _, err := c.Write([]byte(part)); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := io.ReadFull(c, buf[:5]); err != nil || string(buf[:5]) != "ping\n" {
			t.Fatalf("reply %d: %q %v", i, buf[:5], err)
		}
	}
	_ = c.Close()
	<-done
	if got := p.count(); got != 3 {
		t.Fatalf("round trips = %d, want 3", got)
	}
}

// echoLines answers every line from c with itself until c is closed.
func echoLines(c net.Conn) {
	defer func() { _ = c.Close() }()
	var line bytes.Buffer
	b := make([]byte, 1)
	for {
		if _, err := c.Read(b); err != nil {
			return
		}
		line.WriteByte(b[0])
		if b[0] == '\n' {
			_, _ = c.Write(line.Bytes())
			line.Reset()
		}
	}
}

func TestStageSamplesParseServerTiming(t *testing.T) {
	s := newStageSamples()
	s.add(`auth;dur=0.250, psp-commit;dur=4.000, commits;desc=9, commit-each;desc="4.000 3.500", total;dur=40.5, bad;dur=x`)
	s.add(`total;dur=50`)
	if got := s.order; len(got) != 3 || got[0] != "auth" || got[2] != "total" {
		t.Fatalf("order = %v", got)
	}
	if got := s.sorted("total"); len(got) != 2 || got[0] != 40500*time.Microsecond || got[1] != 50*time.Millisecond {
		t.Fatalf("total = %v", got)
	}
	if s.medianCommits() != 9 || len(s.each) != 2 || s.sortedEach()[0] != 3500*time.Microsecond {
		t.Fatalf("commits = %v, each = %v", s.commits, s.each)
	}
}

func TestMedianRunByP99(t *testing.T) {
	run := func(p99ms int) loadResult {
		return loadResult{elapsed: time.Second, latencies: []time.Duration{time.Duration(p99ms) * time.Millisecond}}
	}
	l := levelResult{concurrency: 1, runs: []loadResult{run(30), run(10), run(20)}}
	if got := l.medianRun().latencies[0]; got != 20*time.Millisecond {
		t.Fatalf("median run p99 = %s", got)
	}
	if lo, hi := l.spread(latencyAt(p99)); lo != 10 || hi != 30 {
		t.Fatalf("spread = %v to %v", lo, hi)
	}
}

func TestReportMentionsTarget(t *testing.T) {
	timed := newStageSamples()
	timed.add(`terminal-to-response;dur=3, commits;desc=9, commit-each;desc="1 1 1"`)
	one := loadResult{concurrency: 1, elapsed: time.Second, latencies: []time.Duration{15 * time.Millisecond}, stages: timed}
	r := report{opts: options{duration: time.Second, runs: 1, identities: 1, stormClients: 1, stormPayments: 1, stormAttempts: 1},
		loads: []levelResult{{concurrency: 1, runs: []loadResult{one}},
			{concurrency: targetConcurrency, runs: []loadResult{{concurrency: targetConcurrency, elapsed: time.Second,
				latencies: []time.Duration{time.Millisecond}}}}},
		roundTrips: roundTripResult{payments: 1, roundTrips: 14,
			reads: []readRoundTrips{{path: "GET /v1/accounts", requests: 4, roundTrips: 4}}},
		storms: []stormResult{{policy: reuseKeys, logical: 1, debited: 1}}}
	var b bytes.Buffer
	if err := r.write(&b); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"| p99 at concurrency 16 (median run) | 100.0 ms | 1.0 ms | met |",
		"commit floor + 10.0 ms = 20.0 ms | 15.0 ms | met |", "| 5.0 ms | 3.0 ms | met |",
		"| Database round trips per payment | 16 | 14.0 | met |", "| `terminal-to-response` (ms) | 3.0 |",
		"| one key per payment | 1 |", "Round trips per payment", "| `GET /v1/accounts` | 4 | 0 | 0 | 4 | 1.0 |"} {
		if !strings.Contains(b.String(), want) {
			t.Errorf("report lacks %q:\n%s", want, b.String())
		}
	}
}

func TestReportExplainsMissedP99(t *testing.T) {
	stages := func(each string) stageSamples {
		s := newStageSamples()
		s.add(`commits;desc=7, commit-each;desc="` + each + `"`)
		return s
	}
	level := func(c int, latency time.Duration, each string) levelResult {
		return levelResult{concurrency: c, runs: []loadResult{{concurrency: c, elapsed: time.Second,
			latencies: []time.Duration{latency}, stages: stages(each)}}}
	}
	for _, c := range []struct {
		p99  time.Duration
		want bool
	}{{150 * time.Millisecond, true}, {50 * time.Millisecond, false}} {
		r := report{opts: options{duration: time.Second, runs: 1, identities: 1},
			loads: []levelResult{level(1, 20*time.Millisecond, "3.5 3.5"), level(targetConcurrency, c.p99, "7.1 7.1")}}
		var b bytes.Buffer
		r.writeTargets(&b)
		reason := "the median actor commit took 3.5 ms at concurrency 1 and 7.1 ms at concurrency 16"
		if got := strings.Contains(b.String(), reason); got != c.want {
			t.Errorf("p99 %s: reason shown %v, want %v:\n%s", c.p99, got, c.want, b.String())
		}
	}
}
