// Command detlint runs the determinism analyzer.
package main

import (
	"golang.org/x/tools/go/analysis/singlechecker"

	"github.com/shAsh-cy/switchyard/tools/detlint"
)

func main() { singlechecker.Main(detlint.Analyzer) }
