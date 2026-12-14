//go:build mutation

package core_test

import (
	"slices"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/coretest"
	"github.com/shAsh-cy/switchyard/internal/core/mutation"
)

// TestRetentionM18ShrinksTheWindow checks that M18 prunes a key a tenth of
// the window after its last message.
func TestRetentionM18ShrinksTheWindow(t *testing.T) {
	set, err := mutation.New(mutation.M18)
	if err != nil {
		t.Fatal(err)
	}
	r := core.NewRetention[core.TxnID](window, set)
	c := &coretest.Clock{}
	r.Settle(1, c)
	at(c, 1)
	if got := r.Expired(c, nil); !slices.Equal(got, []core.TxnID{1}) {
		t.Fatalf("M18 expired %v after 1 s of a 10 s window, want [1]", got)
	}
}
