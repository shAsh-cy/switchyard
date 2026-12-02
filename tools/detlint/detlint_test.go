package detlint_test

import (
	"testing"

	"golang.org/x/tools/go/analysis/analysistest"

	"github.com/shAsh-cy/switchyard/tools/detlint"
)

// TestRules runs the analyzer over one testdata package per rule. Each
// package has lines that break the rule, lines allowed by a directive, and
// lines that are fine.
func TestRules(t *testing.T) {
	pkgs := []string{"imports", "goroutine", "channel", "selects", "floats", "maprange", "allow"}
	for _, pkg := range pkgs {
		t.Run(pkg, func(t *testing.T) {
			analysistest.Run(t, analysistest.TestData(), detlint.Analyzer, pkg)
		})
	}
}

// TestTestFilesExempt loads a package with its tests. Only the test file
// breaks rules, so no diagnostic is expected.
func TestTestFilesExempt(t *testing.T) {
	analysistest.Run(t, analysistest.TestData(), detlint.Analyzer, "testfile")
}
