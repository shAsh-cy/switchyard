package detlint

import (
	"fmt"
	"go/ast"
	"go/token"
	"go/types"
	"strconv"
	"strings"

	"golang.org/x/tools/go/analysis"
)

// forbiddenImports are packages whose behaviour depends on the scheduler,
// the wall clock, the operating system, or memory layout.
var forbiddenImports = []string{
	"sync", "sync/atomic", "time", "math/rand", "math/rand/v2", "crypto/rand",
	"os", "net", "unsafe", "reflect",
}

// finding is a diagnostic held until allow directives have been applied.
type finding struct {
	pos  token.Pos
	line int
	rule string
	msg  string
}

// lineRule identifies at most one finding per rule per line, so that one
// float expression does not produce a diagnostic for each subexpression.
type lineRule struct {
	line int
	rule string
}

// fileChecker checks one non-test file.
type fileChecker struct {
	pass      *analysis.Pass
	file      *ast.File
	findings  []finding
	seen      map[lineRule]bool
	codeLines map[int]bool
}

func newFileChecker(pass *analysis.Pass, f *ast.File) *fileChecker {
	return &fileChecker{
		pass:      pass,
		file:      f,
		seen:      map[lineRule]bool{},
		codeLines: map[int]bool{},
	}
}

func (c *fileChecker) line(pos token.Pos) int {
	return c.pass.Fset.Position(pos).Line
}

func (c *fileChecker) add(pos token.Pos, rule, format string, args ...any) {
	key := lineRule{line: c.line(pos), rule: rule}
	if c.seen[key] {
		return
	}
	c.seen[key] = true
	c.findings = append(c.findings, finding{pos: pos, line: key.line, rule: rule, msg: fmt.Sprintf(format, args...)})
}

func (c *fileChecker) checkImports() {
	for _, imp := range c.file.Imports {
		path, err := strconv.Unquote(imp.Path.Value)
		if err != nil {
			continue
		}
		for _, bad := range forbiddenImports {
			if path == bad || strings.HasPrefix(path, bad+"/") {
				c.add(imp.Pos(), RuleImport, "import %q is forbidden in deterministic code", path)
			}
		}
	}
}

// visit is the ast.Inspect callback. It records which lines hold code, so
// that a directive alone on a line can be told from a trailing one.
func (c *fileChecker) visit(n ast.Node) bool {
	switch n := n.(type) {
	case nil, *ast.CommentGroup:
		return false
	case *ast.ImportSpec:
		c.codeLines[c.line(n.Pos())] = true
		return false
	case *ast.GoStmt:
		c.add(n.Pos(), RuleGoroutine, "go statement starts a goroutine")
	case *ast.SelectStmt:
		c.add(n.Pos(), RuleSelect, "select statement depends on the scheduler")
	case *ast.SendStmt:
		c.add(n.Arrow, RuleChannel, "channel send")
	case *ast.UnaryExpr:
		if n.Op == token.ARROW {
			c.add(n.Pos(), RuleChannel, "channel receive")
		}
	case *ast.RangeStmt:
		if isMap(c.pass.TypesInfo.TypeOf(n.X)) {
			c.add(n.Pos(), RuleMapRange, "range over a map has a random order; use ordered.Keys")
		}
	case *ast.BasicLit:
		if n.Kind == token.FLOAT || n.Kind == token.IMAG {
			c.add(n.Pos(), RuleFloat, "floating-point literal %s", n.Value)
		}
	}
	c.codeLines[c.line(n.Pos())] = true
	if e, ok := n.(ast.Expr); ok {
		c.checkExprType(e)
	}
	return true
}

// checkExprType reports any expression, including a type expression, whose
// type is a floating-point, complex, or channel type.
func (c *fileChecker) checkExprType(e ast.Expr) {
	t := c.pass.TypesInfo.TypeOf(e)
	if t == nil {
		return
	}
	switch u := t.Underlying().(type) {
	case *types.Basic:
		if u.Info()&(types.IsFloat|types.IsComplex) != 0 {
			c.add(e.Pos(), RuleFloat, "floating-point type %s", t)
		}
	case *types.Chan:
		c.add(e.Pos(), RuleChannel, "channel type %s", t)
	}
}

// isMap reports whether t is a map, or a type parameter whose constraint
// admits only maps in some term.
func isMap(t types.Type) bool {
	if t == nil {
		return false
	}
	if tp, ok := t.(*types.TypeParam); ok {
		return constraintHasMap(tp)
	}
	_, ok := t.Underlying().(*types.Map)
	return ok
}

func constraintHasMap(tp *types.TypeParam) bool {
	iface, ok := tp.Constraint().Underlying().(*types.Interface)
	if !ok {
		return false
	}
	for i := range iface.NumEmbeddeds() {
		if embeddedHasMap(iface.EmbeddedType(i)) {
			return true
		}
	}
	return false
}

func embeddedHasMap(t types.Type) bool {
	u, ok := t.(*types.Union)
	if !ok {
		_, isMapType := t.Underlying().(*types.Map)
		return isMapType
	}
	for j := range u.Len() {
		if _, isMapType := u.Term(j).Type().Underlying().(*types.Map); isMapType {
			return true
		}
	}
	return false
}

// flush applies allow directives and reports what remains. Unused
// directives are reported so that the exception list in docs/STATUS.md stays
// accurate.
func (c *fileChecker) flush() {
	allows := c.parseAllows()
	for _, f := range c.findings {
		if a := allows.match(f.line, f.rule); a != nil {
			a.used = true
			continue
		}
		c.pass.Report(analysis.Diagnostic{
			Pos:      f.pos,
			Category: f.rule,
			Message:  fmt.Sprintf("detlint(%s): %s", f.rule, f.msg),
		})
	}
	for _, a := range allows {
		if !a.used {
			c.pass.Reportf(a.pos, "detlint: allow directive for %s suppresses nothing; remove it", a.rule)
		}
	}
}
