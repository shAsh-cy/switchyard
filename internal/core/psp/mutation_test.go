//go:build mutation

package psp_test

import (
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/mutation"
)

// TestM07IgnoresFingerprint shows that reusing a key with a different
// request body gets the original payment's status instead of REJECTED.
func TestM07IgnoresFingerprint(t *testing.T) {
	set, err := mutation.New(mutation.M07)
	if err != nil {
		t.Fatal(err)
	}
	f := newFixture(t)
	f.rig.Env.Mut = set
	f.restart()
	f.drive(core.PSPCompleted)
	f.apply(inOther)
	sent := f.rig.Net.Take()
	if len(sent) != 1 {
		t.Fatalf("sent %+v", sent)
	}
	if r := sent[0]; r.Status != core.StatusCompleted || r.Txn != txn || r.Fingerprint != fp {
		t.Fatalf("reply = %+v, want the original COMPLETED payment", r)
	}
}
