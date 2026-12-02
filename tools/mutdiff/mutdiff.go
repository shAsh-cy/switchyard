// Package mutdiff extracts the code of every mutation hook from the Go
// source and renders it as a unified-style diff, so that docs/MUTATIONS.md
// and the web UI show the real code of each injected bug.
//
// A hook is an if statement whose condition is exactly X.Has(mutation.Mxx)
// or !X.Has(mutation.Mxx). The diff compares the program with the mutation
// off (the - lines) against the program with it on (the + lines):
//
//   - if Has(M) { A } else { B }: B is replaced by A.
//   - if !Has(M) { A } [else { B }]: A is replaced by B, or removed.
//   - if Has(M) { A; return ... } followed by statements R in the same
//     block: R is replaced by A, because A returns before R runs.
//   - if Has(M) { A } otherwise: A is added.
//
// Every mutation must have exactly one hook, and every Has(mutation.Mxx)
// call must be a hook condition.
package mutdiff

import (
	"errors"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/shAsh-cy/switchyard/internal/core/mutation"
)

// contextLines is the number of unchanged lines shown around a change.
const contextLines = 2

// ErrHooks reports a mutation without exactly one hook, or a Has call that
// is not a hook condition.
var ErrHooks = errors.New("mutdiff: malformed mutation hooks")

// Hook is one mutation hook found in the source.
type Hook struct {
	ID mutation.ID
	// File is the slash-separated path relative to the scanned root.
	File string
	// Line is the line of the hook's if statement.
	Line int
	// Func is the declaration line of the enclosing function.
	Func string
	// Diff is the rendered unified-style diff.
	Diff string
}

// skipDir reports whether a directory is not part of the Go source tree.
func skipDir(name string) bool {
	return strings.HasPrefix(name, ".") || name == "web" || name == "node_modules" || name == "testdata"
}

// Extract scans every non-test Go file under root and returns one hook per
// mutation, ordered by ID.
func Extract(root string) ([]Hook, error) {
	var hooks []Hook
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			if path != root && skipDir(d.Name()) {
				return filepath.SkipDir
			}
			return nil
		}
		found, err := goFile(root, path)
		hooks = append(hooks, found...)
		return err
	})
	if err != nil {
		return nil, err
	}
	return complete(hooks)
}

// goFile returns the hooks of path if it is a non-test Go file.
func goFile(root, path string) ([]Hook, error) {
	if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
		return nil, nil
	}
	rel, err := filepath.Rel(root, path)
	if err != nil {
		return nil, fmt.Errorf("mutdiff: %w", err)
	}
	src, err := os.ReadFile(path) //nolint:gosec // the generator reads the repository's own source
	if err != nil {
		return nil, fmt.Errorf("mutdiff: %w", err)
	}
	return File(filepath.ToSlash(rel), src)
}

// complete checks that every mutation has exactly one hook and orders them.
func complete(hooks []Hook) ([]Hook, error) {
	slices.SortFunc(hooks, func(a, b Hook) int { return int(a.ID) - int(b.ID) })
	for _, id := range mutation.All() {
		n := 0
		for i := range hooks {
			if hooks[i].ID == id {
				n++
			}
		}
		if n != 1 {
			return nil, fmt.Errorf("%s has %d hooks, want 1: %w", id.Name(), n, ErrHooks)
		}
	}
	return hooks, nil
}

// File returns the hooks in one Go source file. name is used in the diff
// headers and in errors.
func File(name string, src []byte) ([]Hook, error) {
	fset := token.NewFileSet()
	f, err := parser.ParseFile(fset, name, src, parser.SkipObjectResolution)
	if err != nil {
		return nil, fmt.Errorf("mutdiff: %w", err)
	}
	s := &scan{fset: fset, name: name, lines: strings.Split(string(src), "\n")}
	for _, decl := range f.Decls {
		fn, ok := decl.(*ast.FuncDecl)
		if !ok || fn.Body == nil {
			continue
		}
		s.fn = strings.TrimSuffix(strings.TrimSpace(s.line(fset.Position(fn.Pos()).Line)), " {")
		ast.Inspect(fn.Body, s.visit)
	}
	calls := 0
	ast.Inspect(f, func(n ast.Node) bool {
		if _, ok := hookID(n); ok {
			calls++
		}
		return true
	})
	if s.err == nil && calls != len(s.hooks) {
		s.err = fmt.Errorf("%s: %d Has(mutation.Mxx) calls but %d hooks: %w", name, calls, len(s.hooks), ErrHooks)
	}
	return s.hooks, s.err
}

// scan collects the hooks of one file.
type scan struct {
	fset  *token.FileSet
	name  string
	lines []string
	fn    string
	hooks []Hook
	err   error
}

func (s *scan) line(n int) string { return s.lines[n-1] }

func (s *scan) pos(p token.Pos) int { return s.fset.Position(p).Line }

// visit finds hook if statements in every statement list.
func (s *scan) visit(n ast.Node) bool {
	var list []ast.Stmt
	switch b := n.(type) {
	case *ast.BlockStmt:
		list = b.List
	case *ast.CaseClause:
		list = b.Body
	case *ast.CommClause:
		list = b.Body
	default:
		return true
	}
	for i, st := range list {
		is, ok := st.(*ast.IfStmt)
		if !ok || is.Init != nil {
			continue
		}
		id, negated, ok := condition(is.Cond)
		if !ok {
			continue
		}
		s.hooks = append(s.hooks, s.render(id, is, negated, list[i+1:]))
	}
	return true
}

// condition recognises X.Has(mutation.Mxx) and its negation.
func condition(e ast.Expr) (mutation.ID, bool, bool) {
	if u, ok := e.(*ast.UnaryExpr); ok && u.Op == token.NOT {
		id, ok := hookID(u.X)
		return id, true, ok
	}
	id, ok := hookID(e)
	return id, false, ok
}

// hookID recognises a call X.Has(mutation.Mxx).
func hookID(n ast.Node) (mutation.ID, bool) {
	call, ok := n.(*ast.CallExpr)
	if !ok || len(call.Args) != 1 {
		return 0, false
	}
	fun, ok := call.Fun.(*ast.SelectorExpr)
	if !ok || fun.Sel.Name != "Has" {
		return 0, false
	}
	arg, ok := call.Args[0].(*ast.SelectorExpr)
	if !ok {
		return 0, false
	}
	pkg, ok := arg.X.(*ast.Ident)
	if !ok || pkg.Name != "mutation" {
		return 0, false
	}
	id, err := mutation.ParseID(arg.Sel.Name)
	return id, err == nil
}

// render builds the diff of one hook.
func (s *scan) render(id mutation.ID, is *ast.IfStmt, negated bool, rest []ast.Stmt) Hook {
	first, last := s.pos(is.Pos()), s.pos(is.End())
	indent := leading(s.line(first))
	body := s.inner(is.Body)
	var alt []string
	if is.Else != nil {
		alt = s.elseLines(is.Else, indent)
	}
	minus, plus := alt, body
	switch {
	case negated:
		minus, plus = body, alt
	case is.Else == nil && returns(is.Body) && len(rest) > 0:
		minus = s.raw(s.pos(rest[0].Pos()), s.pos(rest[len(rest)-1].End()))
		last = s.pos(rest[len(rest)-1].End())
	}
	var b strings.Builder
	fmt.Fprintf(&b, "--- a/%s\n+++ b/%s (%s)\n@@ %s:%d %s @@\n", s.name, s.name, id.Name(), s.name, first, s.fn)
	for _, l := range s.raw(max(1, first-contextLines), first-1) {
		b.WriteString(" " + l + "\n")
	}
	for _, l := range minus {
		b.WriteString("-" + l + "\n")
	}
	for _, l := range plus {
		b.WriteString("+" + l + "\n")
	}
	for _, l := range s.raw(last+1, min(len(s.lines), last+contextLines)) {
		b.WriteString(" " + l + "\n")
	}
	return Hook{ID: id, File: s.name, Line: first, Func: s.fn, Diff: b.String()}
}

// raw returns source lines from through to, inclusive.
func (s *scan) raw(from, to int) []string {
	if from > to {
		return nil
	}
	return slices.Clone(s.lines[from-1 : to])
}

// inner returns the lines inside a block, one indentation level out.
func (s *scan) inner(b *ast.BlockStmt) []string {
	lines := s.raw(s.pos(b.Lbrace)+1, s.pos(b.Rbrace)-1)
	for i, l := range lines {
		lines[i] = strings.TrimPrefix(l, "\t")
	}
	return lines
}

// elseLines returns the code of an else branch as it would stand in place
// of the if statement.
func (s *scan) elseLines(e ast.Stmt, indent string) []string {
	if b, ok := e.(*ast.BlockStmt); ok {
		return s.inner(b)
	}
	p := s.fset.Position(e.Pos())
	lines := s.raw(p.Line, s.pos(e.End()))
	lines[0] = indent + lines[0][p.Column-1:]
	return lines
}

// returns reports whether a block ends with a return statement.
func returns(b *ast.BlockStmt) bool {
	if len(b.List) == 0 {
		return false
	}
	_, ok := b.List[len(b.List)-1].(*ast.ReturnStmt)
	return ok
}

// leading returns the indentation of a line.
func leading(l string) string { return l[:len(l)-len(strings.TrimLeft(l, " \t"))] }
