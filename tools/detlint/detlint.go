// Package detlint is a go/analysis analyzer that enforces the determinism
// rules for internal/core and internal/sim listed in CONTRIBUTING.md.
package detlint

import (
	"strconv"
	"strings"

	"golang.org/x/tools/go/analysis"
)

// Analyzer reports forbidden imports in deterministic packages. The full rule
// set (goroutines, channels, select, floats, map ranges) is added by the
// tooling workstream.
var Analyzer = &analysis.Analyzer{
	Name: "detlint",
	Doc:  "enforce determinism rules in internal/core and internal/sim",
	Run:  run,
}

var forbiddenImports = []string{
	"sync", "sync/atomic", "time", "math/rand", "math/rand/v2", "crypto/rand",
	"os", "net", "unsafe", "reflect",
}

func run(pass *analysis.Pass) (any, error) {
	for _, f := range pass.Files {
		for _, imp := range f.Imports {
			path, err := strconv.Unquote(imp.Path.Value)
			if err != nil {
				continue
			}
			for _, bad := range forbiddenImports {
				if path == bad || strings.HasPrefix(path, bad+"/") {
					pass.Reportf(imp.Pos(), "detlint: import %q is forbidden in deterministic code", path)
				}
			}
		}
	}
	return nil, nil
}
