// Command switchyard-load measures the sandbox server under load. It starts
// the switchyard-server binary against a PostgreSQL database, drives it
// over HTTP on the loopback interface, and prints a Markdown report:
//
//   - payments per second and end-to-end latency percentiles at several
//     client concurrencies;
//   - a retry storm, with and without reused idempotency keys, and the
//     duplicate debits each produces;
//   - database round trips per payment, counted by a TCP proxy that the
//     server is restarted behind.
//
// Usage:
//
//	switchyard-load -server ./switchyard-server -database-url postgres://...
//
// The server limits requests per client address and per API key. The
// client therefore spreads its requests over many loopback source
// addresses (127.x.y.z), one sandbox each, and keeps every one below both
// limits. Binding to such addresses works on Linux, where all of
// 127.0.0.0/8 is local. It exits nonzero if a measurement fails or if the
// retry storm with reused keys debits any payment twice. All money is fake.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// Exit codes.
const (
	exitOK    = 0
	exitError = 1
	exitUsage = 2
)

// options are the command-line settings.
type options struct {
	server        string
	databaseURL   string
	serverLog     string
	duration      time.Duration
	warmup        time.Duration
	runs          int
	concurrency   []int
	identities    int
	stormClients  int
	stormPayments int
	stormAttempts int
	roundTrips    int
	seed          uint64
}

// Defaults.
const (
	defaultDuration      = 5 * time.Second
	defaultWarmup        = 2 * time.Second
	defaultRuns          = 5
	defaultConcurrency   = "1,16,64"
	defaultIdentities    = 256
	defaultStormClients  = 16
	defaultStormPayments = 25
	defaultStormAttempts = 4
	defaultRoundTrips    = 200
)

func main() {
	os.Exit(run(os.Args[1:], os.Getenv, os.Stdout, os.Stderr))
}

func run(args []string, getenv func(string) string, stdout, stderr io.Writer) int {
	opts, err := parseFlags(args, getenv, stderr)
	if errors.Is(err, flag.ErrHelp) {
		return exitUsage
	}
	if err != nil {
		_, _ = fmt.Fprintln(stderr, "switchyard-load:", err)
		return exitUsage
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := bench(ctx, opts, stdout, stderr); err != nil {
		_, _ = fmt.Fprintln(stderr, "switchyard-load:", err)
		return exitError
	}
	return exitOK
}

func parseFlags(args []string, getenv func(string) string, stderr io.Writer) (options, error) {
	var o options
	var levels string
	fs := flag.NewFlagSet("switchyard-load", flag.ContinueOnError)
	fs.SetOutput(stderr)
	fs.StringVar(&o.server, "server", "", "path of the switchyard-server binary (required)")
	fs.StringVar(&o.databaseURL, "database-url", getenv("SWITCHYARD_TEST_DATABASE_URL"),
		"PostgreSQL URL for the server (default $SWITCHYARD_TEST_DATABASE_URL)")
	fs.StringVar(&o.serverLog, "server-log", "", "file that receives the server's log (default: discarded)")
	fs.DurationVar(&o.duration, "duration", defaultDuration, "length of each measured run")
	fs.DurationVar(&o.warmup, "warmup", defaultWarmup, "length of the discarded warm-up run before each level")
	fs.IntVar(&o.runs, "runs", defaultRuns, "measured runs per concurrency level")
	fs.StringVar(&levels, "concurrency", defaultConcurrency, "comma-separated client concurrencies")
	fs.IntVar(&o.identities, "identities", defaultIdentities, "loopback addresses and sandboxes the load uses")
	fs.IntVar(&o.stormClients, "storm-clients", defaultStormClients, "clients in the retry storm")
	fs.IntVar(&o.stormPayments, "storm-payments", defaultStormPayments, "payments per retry-storm client")
	fs.IntVar(&o.stormAttempts, "storm-attempts", defaultStormAttempts, "short-timeout attempts per storm payment")
	fs.IntVar(&o.roundTrips, "round-trips", defaultRoundTrips, "sequential payments for the round-trip count")
	fs.Uint64Var(&o.seed, "seed", 1, "seed of the retry storm's random choices")
	if err := fs.Parse(args); err != nil {
		return o, err
	}
	var err error
	if o.concurrency, err = parseLevels(levels); err != nil {
		return o, err
	}
	switch {
	case o.server == "":
		return o, errors.New("-server is required")
	case o.databaseURL == "":
		return o, errors.New("-database-url is required")
	case o.duration <= 0 || o.warmup < 0 || o.runs < 1 || o.identities < 1 || o.stormClients < 1 || o.stormPayments < 1 ||
		o.stormAttempts < 1 || o.roundTrips < 1:
		return o, errors.New("durations and counts must be positive")
	case o.identities > maxIdentities || o.stormClients > maxIdentities:
		return o, fmt.Errorf("at most %d identities or storm clients", maxIdentities)
	}
	return o, nil
}

func parseLevels(s string) ([]int, error) {
	var out []int
	for _, f := range strings.Split(s, ",") {
		n, err := strconv.Atoi(strings.TrimSpace(f))
		if err != nil || n < 1 {
			return nil, fmt.Errorf("concurrency %q: want positive integers", f)
		}
		out = append(out, n)
	}
	return out, nil
}

// errDuplicateDebits reports a retry storm with reused keys that debited a
// payment more than once.
var errDuplicateDebits = errors.New("the retry storm with idempotency keys debited a payment more than once")

// bench runs every measurement and writes the report to out.
func bench(ctx context.Context, o options, out, stderr io.Writer) error {
	logw, closeLog, err := openLog(o.serverLog)
	if err != nil {
		return err
	}
	defer closeLog()
	var rep report
	rep.opts = o
	if err := measureDirect(ctx, o, logw, stderr, &rep); err != nil {
		return err
	}
	_, _ = fmt.Fprintln(stderr, "switchyard-load: counting database round trips")
	if rep.roundTrips, err = measureRoundTrips(ctx, o, logw); err != nil {
		return err
	}
	if err := rep.write(out); err != nil {
		return err
	}
	if s := rep.storms[len(rep.storms)-1]; s.policy == reuseKeys && s.duplicateDebits > 0 {
		return errDuplicateDebits
	}
	return nil
}

// measureDirect runs the load levels and the retry storms against a server
// connected to the database directly.
func measureDirect(ctx context.Context, o options, logw, stderr io.Writer, rep *report) error {
	srv, err := startServer(ctx, o.server, o.databaseURL, logw)
	if err != nil {
		return err
	}
	defer srv.stop()
	ids, err := newIdentities(ctx, srv.base, blockLoad, o.identities)
	if err != nil {
		return err
	}
	pool := newIdentityPool(ids)
	for _, c := range o.concurrency {
		_, _ = fmt.Fprintf(stderr, "switchyard-load: concurrency %d: warm-up %s, then %d runs of %s\n",
			c, o.warmup, o.runs, o.duration)
		rep.loads = append(rep.loads, runLevel(ctx, pool, c, o.warmup, o.duration, o.runs))
	}
	for _, p := range []keyPolicy{freshKeys, reuseKeys} {
		_, _ = fmt.Fprintf(stderr, "switchyard-load: retry storm, %s\n", p)
		s, err := runStorm(ctx, srv.base, stormConfig{clients: o.stormClients, payments: o.stormPayments,
			attempts: o.stormAttempts, seed: o.seed}, p)
		if err != nil {
			return err
		}
		rep.storms = append(rep.storms, s)
	}
	return nil
}

func openLog(name string) (io.Writer, func(), error) {
	if name == "" {
		return io.Discard, func() {}, nil
	}
	f, err := os.Create(name) //nolint:gosec // writing the log file the user named is the purpose of -server-log
	if err != nil {
		return nil, nil, err
	}
	return f, func() { _ = f.Close() }, nil
}
