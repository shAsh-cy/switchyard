package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"time"
)

// reportFileMode is the permission of the generated report files.
const reportFileMode = 0o644

// tableMeta describes where and how the table was measured.
type tableMeta struct {
	generatedAt time.Time
	commit      string
	command     string
	machine     string
}

func newTableMeta(root, command string) tableMeta {
	return tableMeta{
		generatedAt: time.Now().UTC().Truncate(time.Second),
		commit:      gitCommit(root),
		command:     command,
		machine:     machine(),
	}
}

// gitCommit returns HEAD, with "-dirty" when tracked files differ from it,
// or "unknown" outside a git checkout.
func gitCommit(root string) string {
	head, err := exec.Command("git", "-C", root, "rev-parse", "HEAD").Output() //nolint:gosec // fixed git subcommand on the repository root flag
	if err != nil {
		return "unknown"
	}
	sha := strings.TrimSpace(string(head))
	status, err := exec.Command("git", "-C", root, "status", "--porcelain", "--untracked-files=no").Output() //nolint:gosec // as above
	if err != nil || len(bytes.TrimSpace(status)) > 0 {
		sha += "-dirty"
	}
	return sha
}

// machine describes the CPU, core count, OS, and Go version.
func machine() string {
	cpu := "unknown CPU"
	if b, err := os.ReadFile("/proc/cpuinfo"); err == nil {
		sc := bufio.NewScanner(bytes.NewReader(b))
		for sc.Scan() {
			if k, v, ok := strings.Cut(sc.Text(), ":"); ok && strings.TrimSpace(k) == "model name" {
				cpu = strings.TrimSpace(v)
				break
			}
		}
	}
	osName := runtime.GOOS + "/" + runtime.GOARCH
	if b, err := os.ReadFile("/proc/sys/kernel/osrelease"); err == nil {
		osName += " " + strings.TrimSpace(string(b))
	}
	return fmt.Sprintf("%s, %d logical CPUs, %s, %s", cpu, runtime.NumCPU(), osName, runtime.Version())
}

// jsonTable is the schema of web/src/gen/mutations.json.
type jsonTable struct {
	Schema      int         `json:"schema"`
	Measured    bool        `json:"measured"`
	GeneratedAt string      `json:"generated_at"`
	Commit      string      `json:"commit"`
	Command     string      `json:"command"`
	Searches    int         `json:"searches"`
	MaxSeeds    uint64      `json:"max_seeds"`
	TimeoutMs   int64       `json:"timeout_ms"`
	Mutations   []jsonEntry `json:"mutations"`
}

type jsonEntry struct {
	ID          string         `json:"id"`
	Title       string         `json:"title"`
	Description string         `json:"description"`
	Notes       string         `json:"notes,omitempty"`
	Expected    []string       `json:"expected"`
	Diff        string         `json:"diff"`
	Detected    int            `json:"detected"`
	Searches    int            `json:"searches"`
	MedianSeeds *uint64        `json:"median_seeds"`
	MedianMs    *int64         `json:"median_ms"`
	Fired       map[string]int `json:"fired"`
	ExampleSeed *uint64        `json:"example_seed"`
}

const jsonSchema = 1

func buildJSON(f *tableFlags, meta *tableMeta, rows []mutationRow) jsonTable {
	t := jsonTable{
		Schema: jsonSchema, Measured: true, GeneratedAt: meta.generatedAt.Format(time.RFC3339),
		Commit: meta.commit, Command: meta.command, Searches: f.searches, MaxSeeds: f.maxSeeds,
		TimeoutMs: f.timeout.Milliseconds(),
	}
	for i := range rows {
		r := &rows[i]
		e := jsonEntry{
			ID: r.hook.ID.Name(), Title: r.info.title, Description: r.info.description, Notes: r.info.notes,
			Expected: r.info.expected, Diff: r.hook.Diff, Detected: r.detected, Searches: len(r.records),
			MedianSeeds: r.medianSeeds, Fired: r.fired,
		}
		if r.medianWall != nil {
			ms := r.medianWall.Milliseconds()
			e.MedianMs = &ms
		}
		if r.example != nil {
			seed := r.example.Seed
			e.ExampleSeed = &seed
		}
		t.Mutations = append(t.Mutations, e)
	}
	return t
}

// writeTable writes the files named by --markdown and --json.
func writeTable(f *tableFlags, meta *tableMeta, rows []mutationRow) error {
	if f.json != "" {
		b, err := json.MarshalIndent(buildJSON(f, meta, rows), "", "  ")
		if err != nil {
			return fmt.Errorf("encode json: %w", err)
		}
		if err := os.WriteFile(f.json, append(b, '\n'), reportFileMode); err != nil { //nolint:gosec // the path the user named
			return fmt.Errorf("write json: %w", err)
		}
	}
	if f.markdown != "" {
		var b bytes.Buffer
		w := &textWriter{w: &b}
		writeMarkdown(w, f, meta, rows)
		if err := os.WriteFile(f.markdown, b.Bytes(), reportFileMode); err != nil { //nolint:gosec // the path the user named
			return fmt.Errorf("write markdown: %w", err)
		}
	}
	return nil
}

// firedList formats a histogram of invariants, in invariant order.
func firedList(fired map[string]int) string {
	if len(fired) == 0 {
		return "none"
	}
	keys := make([]string, 0, len(fired))
	for k := range fired {
		keys = append(keys, k)
	}
	slices.SortFunc(keys, cmpCode)
	parts := make([]string, 0, len(keys))
	for _, k := range keys {
		parts = append(parts, k+" x"+strconv.Itoa(fired[k]))
	}
	return strings.Join(parts, ", ")
}

// cmpCode orders "I2" before "I10".
func cmpCode(a, b string) int {
	x, _ := strconv.Atoi(strings.TrimPrefix(a, "I"))
	y, _ := strconv.Atoi(strings.TrimPrefix(b, "I"))
	return x - y
}

func optSeeds(v *uint64) string {
	if v == nil {
		return "none detected"
	}
	return strconv.FormatUint(*v, 10)
}

func optWall(v *time.Duration) string {
	if v == nil {
		return "none detected"
	}
	return strconv.FormatInt(v.Milliseconds(), 10) + " ms"
}

func exampleSeed(r *mutationRow) string {
	if r.example == nil {
		return "none"
	}
	return strconv.FormatUint(r.example.Seed, 10)
}

// printTable writes the summary for the terminal.
func printTable(w *textWriter, rows []mutationRow) {
	w.printf("%-4s %-9s %-13s %-12s %-22s %s\n", "ID", "detected", "median seeds", "median wall", "fired", "example seed")
	for i := range rows {
		r := &rows[i]
		w.printf("%-4s %-9s %-13s %-12s %-22s %s\n", r.hook.ID.Name(),
			fmt.Sprintf("%d/%d", r.detected, len(r.records)), optSeeds(r.medianSeeds), optWall(r.medianWall),
			firedList(r.fired), exampleSeed(r))
	}
}

func writeMarkdown(w *textWriter, f *tableFlags, meta *tableMeta, rows []mutationRow) {
	w.printf("# Mutation testing\n\n")
	w.printf("Generated by `make mutation-table`; do not edit by hand. Each mutation is an\n")
	w.printf("injected bug (`internal/core/mutation`) compiled in only with the `mutation`\n")
	w.printf("build tag. The table measures how often and how fast the simulator's search\n")
	w.printf("finds each one. All money is fake.\n\n")
	w.printf("| Item | Value |\n|---|---|\n")
	w.printf("| Command | `%s` (built with `-tags mutation`) |\n", meta.command)
	w.printf("| Commit | `%s` |\n", meta.commit)
	w.printf("| Date | %s |\n", meta.generatedAt.Format(time.RFC3339))
	w.printf("| Machine | %s |\n\n", meta.machine)
	writeMethod(w, f)
	w.printf("## Results\n\n")
	w.printf("| ID | Bug | Expected | Detected | Median seeds | Median wall time | Invariants fired | Example seed |\n")
	w.printf("|---|---|---|---|---|---|---|---|\n")
	for i := range rows {
		r := &rows[i]
		w.printf("| %s | %s | %s | %d of %d | %s | %s | %s | %s |\n", r.hook.ID.Name(), r.info.title,
			strings.Join(r.info.expected, ", "), r.detected, len(r.records), optSeeds(r.medianSeeds),
			optWall(r.medianWall), firedList(r.fired), exampleSeed(r))
	}
	w.printf("\n")
	writeChanges(w)
	for i := range rows {
		writeSection(w, &rows[i])
	}
}

func writeMethod(w *textWriter, f *tableFlags) {
	w.printf("## Method\n\n")
	w.printf("- Each mutation is searched %d times, each search on its own. Search i\n", f.searches)
	w.printf("  (from 0) starts at seed 1 + i * %d and runs consecutive seeds with the\n", uint64(searchStride))
	w.printf("  default `swarm` fault profile and the mutation enabled, until the first\n")
	w.printf("  invariant violation, %d seeds, or %s of wall time. The time limit is\n", f.maxSeeds, f.timeout)
	w.printf("  checked between seeds, so a seed already running finishes.\n")
	w.printf("- The searches run in parallel on %d share-nothing workers, so a wall\n", f.workers)
	w.printf("  time is that of one search on a fully loaded machine.\n")
	w.printf("- Seeds to detection counts the detecting seed. Medians are over the\n")
	w.printf("  searches that detected the bug; for an even count the lower middle\n")
	w.printf("  value is used.\n")
	w.printf("- The example seed is the detecting run with the fewest events. It was\n")
	w.printf("  confirmed by rerunning it in record mode, which reproduced the same\n")
	w.printf("  violation at the same event, and it is in the regression corpus\n")
	w.printf("  `testdata/seeds/mutations.txt`.\n")
	w.printf("- The diffs below are extracted from the source by `tools/mutdiff`: the\n")
	w.printf("  - lines are the code with the mutation off, the + lines with it on.\n\n")
}

func writeSection(w *textWriter, r *mutationRow) {
	w.printf("## %s %s\n\n", r.hook.ID.Name(), r.info.title)
	w.printf("%s\n\n", r.info.description)
	w.printf("Hook: `%s` in `%s`, line %d.\n\n", r.hook.Func, r.hook.File, r.hook.Line)
	w.printf("Expected catcher: %s. Detected in %d of %d searches; invariants fired: %s.\n\n",
		strings.Join(r.info.expected, ", "), r.detected, len(r.records), firedList(r.fired))
	if r.aborted > 0 {
		w.printf("Seeds that ended with a simulator error, such as the event limit, instead of a\n"+
			"result, and counted as not detecting: %d.\n\n", r.aborted)
	}
	if r.info.notes != "" {
		w.printf("%s\n\n", r.info.notes)
	}
	if e := r.example; e != nil {
		w.printf("Example: `%s` reports %s at %s (event %d): %s\n\n", e.Repro, e.Invariant, e.Time, e.Seq, e.Detail)
	}
	w.printf("```diff\n%s```\n\n", r.hook.Diff)
}
