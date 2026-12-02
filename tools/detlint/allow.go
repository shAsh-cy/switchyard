package detlint

import (
	"go/token"
	"strings"
)

// allowPrefix starts a directive. It has no space after the slashes, like
// other Go directives, so gofmt leaves it alone.
const allowPrefix = "//detlint:allow"

// allowance is one well-formed directive.
type allowance struct {
	pos    token.Pos
	target int // the line it applies to
	rule   string
	used   bool
}

// allowances holds the directives of one file.
type allowances []*allowance

func (as allowances) match(line int, rule string) *allowance {
	for _, a := range as {
		if a.target == line && a.rule == rule {
			return a
		}
	}
	return nil
}

// parseAllows collects the directives of the file and reports malformed
// ones. A directive on a line that holds code applies to that line; a
// directive alone on its line applies to the next line.
func (c *fileChecker) parseAllows() allowances {
	var out allowances
	for _, group := range c.file.Comments {
		for _, cm := range group.List {
			rest, ok := strings.CutPrefix(cm.Text, allowPrefix)
			if !ok || (rest != "" && rest[0] != ' ' && rest[0] != '\t') {
				continue
			}
			// A further "//" starts an unrelated comment, not the reason.
			rest, _, _ = strings.Cut(rest, "//")
			fields := strings.Fields(rest)
			switch {
			case len(fields) == 0:
				c.pass.Reportf(cm.Pos(), "detlint: allow directive needs a rule and a reason")
				continue
			case !knownRule(fields[0]):
				c.pass.Reportf(cm.Pos(), "detlint: allow directive names unknown rule %q (known: %s)",
					fields[0], strings.Join(Rules, ", "))
				continue
			case len(fields) == 1:
				c.pass.Reportf(cm.Pos(), "detlint: allow directive for %s needs a reason", fields[0])
				continue
			}
			line := c.line(cm.Pos())
			if !c.codeLines[line] {
				line++
			}
			out = append(out, &allowance{pos: cm.Pos(), target: line, rule: fields[0]})
		}
	}
	return out
}
