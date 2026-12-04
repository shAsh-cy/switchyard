package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const (
	plain = `mode: set
m/internal/a/a.go:1.1,2.2 3 1
m/internal/a/a.go:3.1,4.2 1 0
m/internal/b/b.go:1.1,2.2 2 0
m/cmd/x/x.go:1.1,2.2 5 1
`
	tagged = `mode: set
m/internal/a/a.go:3.1,4.2 1 1
m/internal/b/b.go:1.1,2.2 2 0
m/internal/b/tagged.go:1.1,2.2 4 1
`
)

func TestMergeCountsEachBlockOnce(t *testing.T) {
	p := NewProfile()
	for _, s := range []string{plain, tagged} {
		if err := p.Add(strings.NewReader(s), "m/internal/"); err != nil {
			t.Fatal(err)
		}
	}
	pkgs, total := p.Summarize()
	want := []Coverage{
		{Package: "m/internal/a", Statements: 4, Covered: 4, Percent: 100},
		{Package: "m/internal/b", Statements: 6, Covered: 4, Percent: 4 * 100.0 / 6},
	}
	if len(pkgs) != len(want) {
		t.Fatalf("packages = %+v, want %+v", pkgs, want)
	}
	for i := range want {
		if pkgs[i] != want[i] {
			t.Errorf("package %d = %+v, want %+v", i, pkgs[i], want[i])
		}
	}
	if total.Statements != 10 || total.Covered != 8 || total.Percent != 80 {
		t.Errorf("total = %+v, want 8 of 10", total)
	}
}

func TestMalformedLine(t *testing.T) {
	for _, line := range []string{"m/internal/a.go:1.1,2.2 x 1", "m/internal/a.go 1 1", "m/internal/a.go:1.1,2.2 1"} {
		err := NewProfile().Add(strings.NewReader(line+"\n"), "m/internal/")
		if !errors.Is(err, ErrProfile) {
			t.Errorf("%q: err = %v, want ErrProfile", line, err)
		}
	}
}

func TestRunGate(t *testing.T) {
	dir := t.TempDir()
	prof := filepath.Join(dir, "a.out")
	if err := os.WriteFile(prof, []byte(plain), 0o600); err != nil {
		t.Fatal(err)
	}
	summary := filepath.Join(dir, "s.json")
	for _, tc := range []struct {
		min  string
		pass bool
	}{{"50", true}, {"51", false}} {
		var out strings.Builder
		pass, err := run([]string{"-prefix", "m/internal/", "-trim", "m/", "-min", tc.min, "-json", summary, prof}, &out)
		if err != nil {
			t.Fatal(err)
		}
		if pass != tc.pass {
			t.Errorf("min %s: pass = %v, want %v", tc.min, pass, tc.pass)
		}
		if !strings.Contains(out.String(), "internal/b ") || !strings.Contains(out.String(), "total") {
			t.Errorf("table lacks rows:\n%s", out.String())
		}
	}
	data, err := os.ReadFile(summary)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(data), `"pass": false`) {
		t.Errorf("summary = %s", data)
	}
}
