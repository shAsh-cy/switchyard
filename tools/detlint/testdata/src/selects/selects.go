// Package selects exercises the select rule.
package selects

// Wait blocks forever.
func Wait() {
	select {} // want `detlint\(select\): select statement`
}

// Allowed blocks forever too.
func Allowed() {
	//detlint:allow select exercised by the test
	select {}
}
