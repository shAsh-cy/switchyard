// Command switchyard-sim runs, searches, replays, and benchmarks
// deterministic simulations of the Switchyard payment protocol.
//
// Exit codes: 0 success, 1 an invariant violation, 2 a usage error, 3 any
// other failure.
package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"strconv"

	"github.com/shAsh-cy/switchyard/cmd/internal/world"
	"github.com/shAsh-cy/switchyard/internal/core/mutation"
	"github.com/shAsh-cy/switchyard/internal/sim"
)

// Exit codes.
const (
	exitOK        = 0
	exitViolation = 1
	exitUsage     = 2
	exitFailure   = 3
)

// errUsage marks errors caused by the command line.
var errUsage = errors.New("usage")

// textWriter writes formatted text and keeps the first write error, so that
// output code stays linear and the error is checked once.
type textWriter struct {
	w   io.Writer
	err error
}

func (t *textWriter) printf(format string, args ...any) {
	if t.err == nil {
		_, t.err = fmt.Fprintf(t.w, format, args...)
	}
}

// env is where a command writes.
type env struct {
	stdout *textWriter
	stderr *textWriter
}

func newEnv(stdout, stderr io.Writer) *env {
	return &env{stdout: &textWriter{w: stdout}, stderr: &textWriter{w: stderr}}
}

// command is one subcommand.
type command struct {
	name    string
	summary string
	run     func(args []string, e *env) int
}

func commands() []command {
	return []command{
		{"run", "run one seed and check every invariant", cmdRun},
		{"search", "run many seeds in parallel until a violation", cmdSearch},
		{"replay", "print the timeline of a seed or a trace file", cmdReplay},
		{"bench", "measure simulator throughput", cmdBench},
		{"mutation-table", "measure how fast search finds each injected bug", cmdMutationTable},
		{"stories", "find the shortest run that shows each focused story", cmdStories},
	}
}

func main() {
	os.Exit(run(os.Args[1:], newEnv(os.Stdout, os.Stderr)))
}

// run dispatches args to a subcommand and returns the exit code.
func run(args []string, e *env) int {
	if len(args) == 0 {
		usage(e.stderr)
		return exitUsage
	}
	switch args[0] {
	case "-h", "-help", "--help", "help":
		usage(e.stdout)
		return exitOK
	}
	for _, c := range commands() {
		if c.name == args[0] {
			return c.run(args[1:], e)
		}
	}
	e.stderr.printf("switchyard-sim: unknown command %q\n", args[0])
	usage(e.stderr)
	return exitUsage
}

func usage(w *textWriter) {
	w.printf("Usage: switchyard-sim <command> [flags]\n")
	w.printf("\n")
	w.printf("Commands:\n")
	for _, c := range commands() {
		w.printf("  %-15s %s\n", c.name, c.summary)
	}
	w.printf("\n")
	w.printf("Run 'switchyard-sim <command> --help' for the flags of a command.\n")
	w.printf("Exit codes: 0 success, 1 invariant violation, 2 usage error, 3 other failure.\n")
}

// newFlagSet returns a flag set that reports errors instead of exiting.
func newFlagSet(name, synopsis string, e *env) *flag.FlagSet {
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	fs.SetOutput(e.stderr.w)
	fs.Usage = func() {
		e.stderr.printf("Usage: switchyard-sim %s [flags]\n\n%s\n\nFlags:\n", name, synopsis)
		fs.PrintDefaults()
	}
	return fs
}

// parse parses args. When it returns false the command must exit with the
// returned code: 0 after --help, 2 after a usage error.
func parse(fs *flag.FlagSet, args []string, e *env) (int, bool) {
	err := fs.Parse(args)
	if errors.Is(err, flag.ErrHelp) {
		return exitOK, false
	}
	if err != nil {
		return exitUsage, false
	}
	if fs.NArg() > 0 {
		e.stderr.printf("switchyard-sim %s: unexpected arguments %q\n", fs.Name(), fs.Args())
		return exitUsage, false
	}
	return exitOK, true
}

// fail prints err and returns its exit code.
func fail(e *env, name string, err error) int {
	e.stderr.printf("switchyard-sim %s: %v\n", name, err)
	if isUsageError(err) {
		return exitUsage
	}
	return exitFailure
}

func isUsageError(err error) bool {
	for _, target := range []error{errUsage, mutation.ErrDisabled, mutation.ErrUnknown, world.ErrOptions, sim.ErrConfig} {
		if errors.Is(err, target) {
			return true
		}
	}
	return false
}

// outputFormat is the --json flag of commands that print a result.
type outputFormat uint8

// Output formats.
const (
	formatText outputFormat = iota
	formatJSON
)

// IsBoolFlag lets --json be given without a value.
func (f *outputFormat) IsBoolFlag() bool { return true }

func (f *outputFormat) String() string { return strconv.FormatBool(*f == formatJSON) }

// Set implements flag.Value.
func (f *outputFormat) Set(s string) error {
	v, err := strconv.ParseBool(s)
	if err != nil {
		return fmt.Errorf("--json %q: %w", s, err)
	}
	*f = formatText
	if v {
		*f = formatJSON
	}
	return nil
}

// registerJSON adds --json to fs.
func registerJSON(fs *flag.FlagSet, f *outputFormat) {
	fs.Var(f, "json", "print the result as JSON")
}

// result is the outcome of a command.
type result interface {
	// print writes the result for humans.
	print(w *textWriter)
	// violated reports whether the result contains an invariant violation.
	violated() bool
}

// finish prints r and returns the command's exit code.
func finish(e *env, name string, f outputFormat, r result) int {
	if f == formatJSON {
		if err := writeJSON(e.stdout.w, r); err != nil {
			return fail(e, name, err)
		}
	} else {
		r.print(e.stdout)
	}
	if e.stdout.err != nil {
		return fail(e, name, e.stdout.err)
	}
	if r.violated() {
		return exitViolation
	}
	return exitOK
}

// writeJSON writes v as indented JSON.
func writeJSON(w io.Writer, v any) error {
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	if err := enc.Encode(v); err != nil {
		return fmt.Errorf("encode json: %w", err)
	}
	return nil
}
