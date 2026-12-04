// Command covreport merges Go text coverage profiles, prints statement
// coverage per package and in total, writes a JSON summary, and fails when
// the total is below a minimum.
//
// Profiles from builds with different tags cover different file sets. A
// block is identified by its file and position, so a block present in
// several profiles counts once, and it is covered if any profile ran it.
//
// Usage:
//
//	go run ./tools/covreport -prefix github.com/shAsh-cy/switchyard/internal/ \
//	    -min 80 -json coverage/go.json a.out b.out
package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"os"
	"path"
	"slices"
	"strconv"
	"strings"
)

// ErrProfile reports a malformed coverage profile line.
var ErrProfile = errors.New("covreport: malformed profile line")

const (
	// percentScale converts a ratio to a percentage.
	percentScale = 100
	// summaryMode is the file mode of the JSON summary.
	summaryMode = 0o644
)

// block is the value of one coverage block: its statement count and whether
// any profile ran it.
type block struct {
	stmts   int
	covered bool
}

// Profile is a merged set of coverage blocks keyed by file and position.
type Profile struct {
	blocks map[string]block
}

// NewProfile returns an empty profile.
func NewProfile() *Profile {
	return &Profile{blocks: map[string]block{}}
}

// Add merges the blocks of one text profile whose file paths start with
// prefix.
func (p *Profile) Add(r io.Reader, prefix string) error {
	sc := bufio.NewScanner(r)
	for sc.Scan() {
		line := sc.Text()
		if line == "" || strings.HasPrefix(line, "mode:") || !strings.HasPrefix(line, prefix) {
			continue
		}
		key, stmts, count, err := parseLine(line)
		if err != nil {
			return err
		}
		b := p.blocks[key]
		b.stmts = stmts
		b.covered = b.covered || count > 0
		p.blocks[key] = b
	}
	if err := sc.Err(); err != nil {
		return fmt.Errorf("covreport: read profile: %w", err)
	}
	return nil
}

// parseLine splits "file:start,end stmts count" into the block key, the
// statement count, and the execution count.
func parseLine(line string) (key string, stmts, count int, err error) {
	fields := strings.Fields(line)
	const want = 3
	if len(fields) != want || !strings.Contains(fields[0], ":") {
		return "", 0, 0, fmt.Errorf("%w: %q", ErrProfile, line)
	}
	stmts, err = strconv.Atoi(fields[1])
	if err != nil {
		return "", 0, 0, fmt.Errorf("%w: %q", ErrProfile, line)
	}
	count, err = strconv.Atoi(fields[2])
	if err != nil {
		return "", 0, 0, fmt.Errorf("%w: %q", ErrProfile, line)
	}
	return fields[0], stmts, count, nil
}

// Coverage is the statement coverage of one package or of the total.
type Coverage struct {
	Package    string  `json:"package"`
	Statements int     `json:"statements"`
	Covered    int     `json:"covered"`
	Percent    float64 `json:"percent"`
}

func (c *Coverage) add(b block) {
	c.Statements += b.stmts
	if b.covered {
		c.Covered += b.stmts
	}
}

func (c *Coverage) finish() {
	if c.Statements > 0 {
		c.Percent = float64(c.Covered) * percentScale / float64(c.Statements)
	}
}

// Summarize returns the coverage of each package, sorted by import path,
// and the total.
func (p *Profile) Summarize() (pkgs []Coverage, total Coverage) {
	byPkg := map[string]*Coverage{}
	total.Package = "total"
	for key, b := range p.blocks {
		file := key[:strings.LastIndex(key, ":")]
		pkg := path.Dir(file)
		c, ok := byPkg[pkg]
		if !ok {
			c = &Coverage{Package: pkg}
			byPkg[pkg] = c
		}
		c.add(b)
		total.add(b)
	}
	for _, c := range byPkg {
		c.finish()
		pkgs = append(pkgs, *c)
	}
	slices.SortFunc(pkgs, func(a, b Coverage) int { return strings.Compare(a.Package, b.Package) })
	total.finish()
	return pkgs, total
}

// Summary is the JSON document written by -json.
type Summary struct {
	Minimum  float64    `json:"minimum"`
	Total    Coverage   `json:"total"`
	Packages []Coverage `json:"packages"`
	Pass     bool       `json:"pass"`
}

// WriteTable prints one line per package, marking those below min, then
// the total.
func WriteTable(w io.Writer, s Summary, trim string) error {
	var b strings.Builder
	fmt.Fprintf(&b, "%-44s %10s %10s %8s\n", "package", "statements", "covered", "percent")
	for _, c := range append(slices.Clone(s.Packages), s.Total) {
		mark := ""
		if c.Percent < s.Minimum {
			mark = "  below " + strconv.FormatFloat(s.Minimum, 'f', -1, 64)
		}
		name := strings.TrimPrefix(c.Package, trim)
		fmt.Fprintf(&b, "%-44s %10d %10d %7.1f%%%s\n", name, c.Statements, c.Covered, c.Percent, mark)
	}
	_, err := io.WriteString(w, b.String())
	return err
}

func run(args []string, stdout io.Writer) (bool, error) {
	fs := flag.NewFlagSet("covreport", flag.ContinueOnError)
	prefix := fs.String("prefix", "", "count only files whose import path starts with this prefix")
	trim := fs.String("trim", "", "prefix removed from package names in the table")
	minimum := fs.Float64("min", 0, "minimum total statement coverage in percent")
	jsonOut := fs.String("json", "", "write the summary as JSON to this file")
	if err := fs.Parse(args); err != nil {
		return false, err
	}
	p := NewProfile()
	for _, name := range fs.Args() {
		if err := addFile(p, name, *prefix); err != nil {
			return false, err
		}
	}
	pkgs, total := p.Summarize()
	s := Summary{Minimum: *minimum, Total: total, Packages: pkgs, Pass: total.Percent >= *minimum}
	if err := WriteTable(stdout, s, *trim); err != nil {
		return false, err
	}
	if *jsonOut != "" {
		data, err := json.MarshalIndent(s, "", "  ")
		if err != nil {
			return false, fmt.Errorf("covreport: encode summary: %w", err)
		}
		if err := os.WriteFile(*jsonOut, append(data, '\n'), summaryMode); err != nil {
			return false, fmt.Errorf("covreport: write summary: %w", err)
		}
	}
	return s.Pass, nil
}

func addFile(p *Profile, name, prefix string) error {
	f, err := os.Open(name) //nolint:gosec // the profile path is a command-line argument
	if err != nil {
		return fmt.Errorf("covreport: %w", err)
	}
	defer func() { _ = f.Close() }()
	return p.Add(f, prefix)
}

func main() {
	pass, err := run(os.Args[1:], os.Stdout)
	if err != nil {
		log.Fatal(err)
	}
	if !pass {
		fmt.Fprintln(os.Stderr, "covreport: total statement coverage is below the minimum")
		os.Exit(1)
	}
}
