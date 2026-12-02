package main

import (
	"errors"
	"strings"
	"testing"
)

const goTestOutput = `goos: linux
goarch: amd64
pkg: github.com/shAsh-cy/switchyard/internal/sim
cpu: Example CPU @ 1.00GHz
BenchmarkRun-8       	     100	  12345 ns/op	  64 B/op	       2 allocs/op	   810.5 events/s
BenchmarkRun-8 some log line
BenchmarkStep-8      	 1000000	       5.25 ns/op	       0 B/op	       0 allocs/op
PASS
ok  	github.com/shAsh-cy/switchyard/internal/sim	2.345s
pkg: github.com/shAsh-cy/switchyard/internal/sim/other
cpu: Example CPU @ 1.00GHz
BenchmarkOther-8 	      10	     99 ns/op
`

func TestGoTest(t *testing.T) {
	var out strings.Builder
	if err := convert("gotest", strings.NewReader(goTestOutput), &out); err != nil {
		t.Fatal(err)
	}
	want := "- goos: linux\n- goarch: amd64\n- cpu: Example CPU @ 1.00GHz\n\n" +
		"| Package | Benchmark | Iterations | ns/op | B/op | allocs/op | events/s |\n" +
		"|---|---|---|---|---|---|---|\n" +
		"| `github.com/shAsh-cy/switchyard/internal/sim` | `BenchmarkRun-8` | 100 | 12345 | 64 | 2 | 810.5 |\n" +
		"| `github.com/shAsh-cy/switchyard/internal/sim` | `BenchmarkStep-8` | 1000000 | 5.25 | 0 | 0 |  |\n" +
		"| `github.com/shAsh-cy/switchyard/internal/sim/other` | `BenchmarkOther-8` | 10 | 99 |  |  |  |\n"
	if out.String() != want {
		t.Errorf("got:\n%s\nwant:\n%s", out.String(), want)
	}
}

func TestGoTestWithoutResults(t *testing.T) {
	var out strings.Builder
	err := convert("gotest", strings.NewReader("PASS\nok x 0.1s\n"), &out)
	if !errors.Is(err, errNoBenchmarks) {
		t.Fatalf("got %v, want errNoBenchmarks", err)
	}
}

func TestJSONObject(t *testing.T) {
	in := `{"seeds": 1000, "events_per_sec": 1.25e6, "mode": "check",
		"machine": {"cores": 8}, "tags": ["a", "b"],
		"runs": [{"seed": 1, "events": 10}, {"seed": 2, "events": 12, "note": "x|y"}]}`
	var out strings.Builder
	if err := convert("json", strings.NewReader(in), &out); err != nil {
		t.Fatal(err)
	}
	want := "| Field | Value |\n|---|---|\n" +
		"| `events_per_sec` | 1.25e6 |\n" +
		"| `machine.cores` | 8 |\n" +
		"| `mode` | check |\n" +
		"| `seeds` | 1000 |\n" +
		"| `tags` | [\"a\",\"b\"] |\n" +
		"\nruns:\n\n" +
		"| events | note | seed |\n|---|---|---|\n" +
		"| 10 |  | 1 |\n" +
		"| 12 | x\\|y | 2 |\n"
	if out.String() != want {
		t.Errorf("got:\n%s\nwant:\n%s", out.String(), want)
	}
}

func TestJSONArray(t *testing.T) {
	var out strings.Builder
	if err := convert("json", strings.NewReader(`[{"b": 2, "a": 1}]`), &out); err != nil {
		t.Fatal(err)
	}
	want := "| a | b |\n|---|---|\n| 1 | 2 |\n"
	if out.String() != want {
		t.Errorf("got:\n%s\nwant:\n%s", out.String(), want)
	}
}

func TestErrors(t *testing.T) {
	cases := []struct {
		format, in string
		want       error
	}{
		{"json", `[1, 2]`, errJSONShape},
		{"json", `"text"`, errJSONShape},
		{"yaml", ``, errUsage},
	}
	for _, c := range cases {
		var out strings.Builder
		if err := convert(c.format, strings.NewReader(c.in), &out); !errors.Is(err, c.want) {
			t.Errorf("convert(%q, %q) = %v, want %v", c.format, c.in, err, c.want)
		}
	}
	var out strings.Builder
	if err := convert("json", strings.NewReader(`{`), &out); err == nil {
		t.Error("truncated JSON did not fail")
	}
}
