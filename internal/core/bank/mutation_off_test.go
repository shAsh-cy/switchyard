//go:build !mutation

package bank_test

import (
	"errors"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core/mutation"
)

// TestMutationsCompiledOut checks that a normal build has no mutations, so
// every mutation hook in the actors is dead code.
func TestMutationsCompiledOut(t *testing.T) {
	if mutation.Enabled {
		t.Fatal("mutation.Enabled is true without the mutation build tag")
	}
	for _, id := range mutation.All() {
		if _, err := mutation.New(id); !errors.Is(err, mutation.ErrDisabled) {
			t.Fatalf("New(%s): err = %v, want ErrDisabled", id.Name(), err)
		}
		if (mutation.Set{}).Has(id) {
			t.Fatalf("Has(%s) is true", id.Name())
		}
	}
}
