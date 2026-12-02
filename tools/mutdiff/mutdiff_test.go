package mutdiff_test

import (
	"errors"
	"strings"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core/mutation"
	"github.com/shAsh-cy/switchyard/tools/mutdiff"
)

const sample = `package p

func (a *A) f() int {
	x := 1
	if a.mut.Has(mutation.M01) {
		x = 2
	} else {
		x = 3
	}
	return x
}

func g(s Set) {
	switch {
	case true:
		if !s.Has(mutation.M02) {
			keep()
		}
		after()
	}
}

func h(s Set) error {
	prepare()
	if s.Has(mutation.M03) {
		early()
		return nil
	}
	late()
	return nil
}

func k(s Set) {
	if s.Has(mutation.M04) {
		extra()
	}
	normal()
	if s.Has(mutation.M05) {
		one()
	} else if other() {
		two()
	}
}
`

func TestFileRendersEveryForm(t *testing.T) {
	hooks, err := mutdiff.File("p/p.go", []byte(sample))
	if err != nil {
		t.Fatal(err)
	}
	want := map[mutation.ID]string{
		mutation.M01: "--- a/p/p.go\n+++ b/p/p.go (M01)\n@@ p/p.go:5 func (a *A) f() int @@\n" +
			" func (a *A) f() int {\n \tx := 1\n-\tx = 3\n+\tx = 2\n \treturn x\n }\n",
		mutation.M02: "@@ p/p.go:16 func g(s Set) @@\n \tswitch {\n \tcase true:\n-\t\tkeep()\n \t\tafter()\n \t}\n",
		mutation.M03: "@@ p/p.go:25 func h(s Set) error @@\n" +
			" func h(s Set) error {\n \tprepare()\n-\tlate()\n-\treturn nil\n+\tearly()\n+\treturn nil\n }\n",
		mutation.M04: "@@ p/p.go:34 func k(s Set) @@\n" +
			" \n func k(s Set) {\n+\textra()\n \tnormal()\n",
		mutation.M05: "-\tif other() {\n-\t\ttwo()\n-\t}\n+\tone()\n }\n",
	}
	if len(hooks) != len(want) {
		t.Fatalf("found %d hooks, want %d", len(hooks), len(want))
	}
	for _, h := range hooks {
		if !strings.Contains(h.Diff, want[h.ID]) {
			t.Errorf("%s diff:\n%s\nwant it to contain:\n%s", h.ID.Name(), h.Diff, want[h.ID])
		}
	}
}

func TestFileRejectsOtherUses(t *testing.T) {
	for _, src := range []string{
		"package p\nfunc f(s Set) bool { return s.Has(mutation.M01) }\n",
		"package p\nfunc f(s Set) {\n\tif s.Has(mutation.M01) && ok() {\n\t\tx()\n\t}\n}\n",
	} {
		if _, err := mutdiff.File("p.go", []byte(src)); !errors.Is(err, mutdiff.ErrHooks) {
			t.Errorf("err = %v for\n%s", err, src)
		}
	}
}

// TestRepositoryHasOneHookPerMutation runs the generator on this
// repository, as switchyard-sim mutation-table does.
func TestRepositoryHasOneHookPerMutation(t *testing.T) {
	hooks, err := mutdiff.Extract("../..")
	if err != nil {
		t.Fatal(err)
	}
	if len(hooks) != mutation.Count {
		t.Fatalf("%d hooks", len(hooks))
	}
	for i, h := range hooks {
		if h.ID != mutation.ID(i+1) || !strings.Contains(h.Diff, "\n+") && !strings.Contains(h.Diff, "\n-") {
			t.Fatalf("hook %d: %+v", i, h)
		}
	}
}
