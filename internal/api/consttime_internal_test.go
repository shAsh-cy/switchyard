package api

import (
	"go/ast"
	"go/parser"
	"go/token"
	"testing"
)

// TestSecretsCompareInConstantTime checks the two places that compare a
// secret's MAC with a stored or received one: the API key check and the
// runtime's message tag check. Each must call hmac.Equal, and neither file
// may compare a MAC or tag with == or bytes.Equal, which stop at the first
// differing byte and so leak how much of a guess was right.
func TestSecretsCompareInConstantTime(t *testing.T) {
	cases := []struct{ file, fn string }{
		{"keys.go", "verify"},
		{"../runtime/auth.go", "Verify"},
	}
	for _, c := range cases {
		f, err := parser.ParseFile(token.NewFileSet(), c.file, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		found := false
		ast.Inspect(f, func(n ast.Node) bool {
			switch n := n.(type) {
			case *ast.FuncDecl:
				if n.Name.Name == c.fn && calls(n, "hmac", "Equal") {
					found = true
				}
			case *ast.CallExpr:
				if isCall(n, "bytes", "Equal") {
					t.Errorf("%s: compares bytes with a non-constant-time call", c.file)
				}
			case *ast.BinaryExpr:
				if (n.Op == token.EQL || n.Op == token.NEQ) && (secretOperand(n.X) || secretOperand(n.Y)) {
					t.Errorf("%s: compares a MAC or tag with %s", c.file, n.Op)
				}
			}
			return true
		})
		if !found {
			t.Errorf("%s: %s does not compare with hmac.Equal", c.file, c.fn)
		}
	}
}

func calls(fn *ast.FuncDecl, pkg, name string) bool {
	hit := false
	ast.Inspect(fn, func(n ast.Node) bool {
		if call, ok := n.(*ast.CallExpr); ok && isCall(call, pkg, name) {
			hit = true
		}
		return !hit
	})
	return hit
}

func isCall(call *ast.CallExpr, pkg, name string) bool {
	sel, ok := call.Fun.(*ast.SelectorExpr)
	if !ok || sel.Sel.Name != name {
		return false
	}
	id, ok := sel.X.(*ast.Ident)
	return ok && id.Name == pkg
}

// secretOperand reports whether e names a MAC or a tag, directly or sliced.
func secretOperand(e ast.Expr) bool {
	switch e := e.(type) {
	case *ast.SliceExpr:
		return secretOperand(e.X)
	case *ast.SelectorExpr:
		return e.Sel.Name == "MAC" || e.Sel.Name == "Tag"
	case *ast.Ident:
		return e.Name == "mac" || e.Name == "tag" || e.Name == "got"
	}
	return false
}
