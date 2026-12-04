//go:build mutation

package groupcommit_test

import (
	"errors"
	"slices"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core/mutation"
	"github.com/shAsh-cy/switchyard/internal/groupcommit"
)

// TestM17SendsBeforeDurable shows the injected bug: with M17 the group's
// messages leave before its write, so a failed write still lets them out.
func TestM17SendsBeforeDurable(t *testing.T) {
	set, err := mutation.New(mutation.M17)
	if err != nil {
		t.Fatal(err)
	}
	st := &failing{}
	g := groupcommit.New[string, arm](st, nil, set)
	write(t, g, 0, []uint64{1}, nil)
	var r released
	if err := g.Commit(&r); !errors.Is(err, errDown) {
		t.Fatalf("err = %v", err)
	}
	if !slices.Equal(r.log, []string{"send 0 Pay"}) {
		t.Fatalf("released %v, want the message only", r.log)
	}
}
