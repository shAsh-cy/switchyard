package main

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"slices"
	"strconv"
	"strings"
)

// errNoBenchmarks reports input without a single benchmark result line.
var errNoBenchmarks = errors.New("benchfmt: no benchmark results in input")

// standardUnits come first, in this order, when present.
var standardUnits = []string{"ns/op", "B/op", "allocs/op"}

// benchRow is one result line of `go test -bench`.
type benchRow struct {
	pkg     string
	name    string
	iters   string
	units   []string // in line order
	metrics map[string]string
}

// goTestResult is the parsed output of `go test -bench`.
type goTestResult struct {
	env   []string // goos, goarch, cpu lines, deduplicated
	rows  []benchRow
	units []string
}

func parseGoTest(r io.Reader) (*goTestResult, error) {
	res := &goTestResult{}
	seenEnv := map[string]bool{}
	seenUnit := map[string]bool{}
	pkg := ""
	sc := bufio.NewScanner(r)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		key, val, isMeta := strings.Cut(line, ": ")
		switch {
		case isMeta && key == "pkg":
			pkg = val
		case isMeta && (key == "goos" || key == "goarch" || key == "cpu"):
			if !seenEnv[line] {
				seenEnv[line] = true
				res.env = append(res.env, line)
			}
		case strings.HasPrefix(line, "Benchmark"):
			if row, ok := parseBenchLine(pkg, line); ok {
				res.rows = append(res.rows, row)
				res.addUnits(row, seenUnit)
			}
		}
	}
	if err := sc.Err(); err != nil {
		return nil, fmt.Errorf("benchfmt: read: %w", err)
	}
	if len(res.rows) == 0 {
		return nil, errNoBenchmarks
	}
	res.orderUnits()
	return res, nil
}

// parseBenchLine parses "BenchmarkX-8  1000  123 ns/op  0 B/op ...".
// Lines that do not have this shape, such as log output, are skipped.
func parseBenchLine(pkg, line string) (benchRow, bool) {
	f := strings.Fields(line)
	if len(f) < 4 || len(f)%2 != 0 {
		return benchRow{}, false
	}
	if _, err := strconv.ParseUint(f[1], 10, 64); err != nil {
		return benchRow{}, false
	}
	row := benchRow{pkg: pkg, name: f[0], iters: f[1], metrics: map[string]string{}}
	for i := 2; i+1 < len(f); i += 2 {
		if _, err := strconv.ParseFloat(f[i], 64); err != nil {
			return benchRow{}, false
		}
		row.units = append(row.units, f[i+1])
		row.metrics[f[i+1]] = f[i]
	}
	return row, true
}

func (res *goTestResult) addUnits(row benchRow, seen map[string]bool) {
	for _, u := range row.units {
		if !seen[u] {
			seen[u] = true
			res.units = append(res.units, u)
		}
	}
}

// orderUnits moves the standard units to the front.
func (res *goTestResult) orderUnits() {
	ordered := make([]string, 0, len(res.units))
	for _, s := range standardUnits {
		if slices.Contains(res.units, s) {
			ordered = append(ordered, s)
		}
	}
	for _, u := range res.units {
		if !slices.Contains(standardUnits, u) {
			ordered = append(ordered, u)
		}
	}
	res.units = ordered
}

func (res *goTestResult) writeMarkdown(w io.Writer) error {
	var b strings.Builder
	for _, e := range res.env {
		fmt.Fprintf(&b, "- %s\n", e)
	}
	if len(res.env) > 0 {
		b.WriteString("\n")
	}
	header := append([]string{"Package", "Benchmark", "Iterations"}, res.units...)
	rows := make([][]string, 0, len(res.rows))
	for _, r := range res.rows {
		cells := []string{"`" + r.pkg + "`", "`" + r.name + "`", r.iters}
		for _, u := range res.units {
			cells = append(cells, r.metrics[u])
		}
		rows = append(rows, cells)
	}
	writeTable(&b, header, rows)
	_, err := io.WriteString(w, b.String())
	return err
}
