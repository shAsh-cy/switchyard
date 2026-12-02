package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/shAsh-cy/switchyard/internal/core/mutation"
)

const committedTable = "../../web/src/gen/mutations.json"

func TestMutationTableUsage(t *testing.T) {
	if !mutation.Enabled {
		code, _, stderr := runCLI("mutation-table", "--json", "x.json")
		if code != exitUsage || !strings.Contains(stderr, "not compiled into this binary") {
			t.Fatalf("exit %d: %s", code, stderr)
		}
		return
	}
	for _, c := range []struct {
		args []string
		want string
	}{
		{[]string{"--searches", "0", "--json", "x"}, "--searches must be between"},
		{[]string{"--max-seeds", "0", "--json", "x"}, "--max-seeds must be between"},
		{[]string{"--timeout", "0s", "--json", "x"}, "--timeout must be positive"},
		{[]string{"--workers", "0", "--json", "x"}, "--workers must be at least 1"},
		{nil, "give --markdown, --json, or both"},
	} {
		code, _, stderr := runCLI(append([]string{"mutation-table"}, c.args...)...)
		if code != exitUsage || !strings.Contains(stderr, c.want) {
			t.Errorf("%q: exit %d: %s", c.args, code, stderr)
		}
	}
}

func TestLowerMedianAndFired(t *testing.T) {
	if got := lowerMedian([]uint64{9, 1, 5, 3}); got != 3 {
		t.Fatalf("median = %d", got)
	}
	if got := lowerMedian([]time.Duration{7}); got != 7 {
		t.Fatalf("median = %d", got)
	}
	if got := firedList(map[string]int{"I8": 2, "I3": 1, "I10": 4}); got != "I3 x1, I8 x2, I10 x4" {
		t.Fatalf("fired = %q", got)
	}
	if searchStart(0) != 1 || searchStart(2) != 2_000_000_015 {
		t.Fatal("search starts")
	}
}

// keys returns the key set of every JSON object in a table file, top level
// and per mutation.
func keys(t *testing.T, b []byte) (top, row []string) {
	t.Helper()
	var doc map[string]json.RawMessage
	if err := json.Unmarshal(b, &doc); err != nil {
		t.Fatal(err)
	}
	var rows []map[string]json.RawMessage
	if err := json.Unmarshal(doc["mutations"], &rows); err != nil || len(rows) != mutation.Count {
		t.Fatalf("mutations: %v, %d rows", err, len(rows))
	}
	for k := range doc {
		top = append(top, k)
	}
	for _, r := range rows {
		var ks []string
		for k := range r {
			ks = append(ks, k)
		}
		slices.Sort(ks)
		if row != nil && !slices.Equal(row, ks) {
			t.Fatalf("rows have different keys: %v and %v", row, ks)
		}
		row = ks
	}
	slices.Sort(top)
	return top, row
}

// TestMutationTableSmall runs a tiny table and checks that the JSON keeps
// the committed schema and that the Markdown names every mutation.
func TestMutationTableSmall(t *testing.T) {
	if !mutation.Enabled {
		t.Skip("needs -tags mutation")
	}
	dir := t.TempDir()
	md, js := filepath.Join(dir, "m.md"), filepath.Join(dir, "m.json")
	code, stdout, stderr := runCLI("mutation-table", "--searches", "1", "--max-seeds", "2", "--timeout", "30s",
		"--workers", "4", "--root", "../..", "--markdown", md, "--json", js)
	if code != exitOK {
		t.Fatalf("exit %d: %s", code, stderr)
	}
	if !strings.Contains(stdout, "M07  1/1") {
		t.Fatalf("summary:\n%s", stdout)
	}
	got, err := os.ReadFile(js)
	if err != nil {
		t.Fatal(err)
	}
	want, err := os.ReadFile(committedTable)
	if err != nil {
		t.Fatal(err)
	}
	gotTop, gotRow := keys(t, got)
	wantTop, wantRow := keys(t, want)
	if !slices.Equal(gotTop, wantTop) || !slices.Equal(gotRow, wantRow) {
		t.Fatalf("keys %v %v, want %v %v", gotTop, gotRow, wantTop, wantRow)
	}
	text, err := os.ReadFile(md)
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range mutation.All() {
		if !strings.Contains(string(text), "\n## "+id.Name()+" ") {
			t.Errorf("markdown has no section for %s", id.Name())
		}
	}
}
