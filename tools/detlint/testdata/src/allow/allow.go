// Package allow exercises malformed and unused directives.
package allow

// Malformed has directives without a reason or with an unknown rule.
func Malformed(m map[int]int) int {
	n := 0
	for range m { //detlint:allow maprange // want `detlint: allow directive for maprange needs a reason` `detlint\(maprange\): range over a map`
		n++
	}
	for range m { //detlint:allow // want `detlint: allow directive needs a rule and a reason` `detlint\(maprange\): range over a map`
		n++
	}
	for range m { //detlint:allow maps reason // want `detlint: allow directive names unknown rule "maps"` `detlint\(maprange\): range over a map`
		n++
	}
	return n
}

// Unused has a directive that suppresses nothing.
func Unused() int {
	return 1 //detlint:allow float nothing here // want `detlint: allow directive for float suppresses nothing`
}

// WrongRule allows a rule other than the one broken.
func WrongRule(m map[int]int) int {
	n := 0
	for range m { //detlint:allow float wrong rule // want `detlint\(maprange\): range over a map` `allow directive for float suppresses nothing`
		n++
	}
	return n
}

// TrailingOnly shows that a trailing directive covers only its own line.
func TrailingOnly(m map[int]int) int {
	n := 1        //detlint:allow maprange wrong line // want `allow directive for maprange suppresses nothing`
	for range m { // want `detlint\(maprange\): range over a map`
		n++
	}
	return n
}
