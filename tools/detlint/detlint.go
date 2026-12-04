// Package detlint is a go/analysis analyzer that enforces the determinism
// rules listed in CONTRIBUTING.md for internal/core, internal/sim,
// internal/invariant, internal/trace, and internal/groupcommit.
//
// Each finding belongs to one rule. A line that must break a rule carries a
// directive comment on the same line or alone on the preceding line:
//
//	//detlint:allow <rule> <reason>
//
// The reason is required. A malformed directive, or one that suppresses
// nothing, is itself reported. Test files are exempt (ADR 0009).
package detlint

import (
	"go/ast"
	"slices"
	"strings"

	"golang.org/x/tools/go/analysis"
)

// Rule names, as written in //detlint:allow directives.
const (
	// RuleImport forbids packages that expose nondeterminism.
	RuleImport = "import"
	// RuleGoroutine forbids go statements.
	RuleGoroutine = "goroutine"
	// RuleChannel forbids channel types, sends, and receives.
	RuleChannel = "channel"
	// RuleSelect forbids select statements.
	RuleSelect = "select"
	// RuleFloat forbids floating-point and complex types and literals.
	RuleFloat = "float"
	// RuleMapRange forbids ranging over a map.
	RuleMapRange = "maprange"
)

// Rules lists every rule name in a stable order.
var Rules = []string{RuleImport, RuleGoroutine, RuleChannel, RuleSelect, RuleFloat, RuleMapRange}

// Analyzer reports constructs that break determinism.
var Analyzer = &analysis.Analyzer{
	Name: "detlint",
	Doc:  "enforce determinism rules in internal/core, internal/sim, internal/invariant, internal/trace, and internal/groupcommit",
	Run:  run,
}

func run(pass *analysis.Pass) (any, error) {
	for _, f := range pass.Files {
		if !isCheckedFile(pass, f) {
			continue
		}
		c := newFileChecker(pass, f)
		c.checkImports()
		ast.Inspect(f, c.visit)
		c.flush()
	}
	return nil, nil
}

// isCheckedFile excludes test files and the test main that go test
// generates, whose name does not end in .go.
func isCheckedFile(pass *analysis.Pass, f *ast.File) bool {
	tf := pass.Fset.File(f.Pos())
	if tf == nil {
		return false
	}
	name := tf.Name()
	return strings.HasSuffix(name, ".go") && !strings.HasSuffix(name, "_test.go")
}

func knownRule(name string) bool { return slices.Contains(Rules, name) }
