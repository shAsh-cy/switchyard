//go:build pg

package pgrepo_test

import (
	"context"
	"testing"

	"github.com/shAsh-cy/switchyard/internal/api/pgrepo/pgrepotest"
	"github.com/shAsh-cy/switchyard/internal/api/repotest"
	"github.com/shAsh-cy/switchyard/internal/runtime"
)

func TestConformance(t *testing.T) {
	repotest.Run(t, func(t *testing.T) repotest.Repo { return pgrepotest.Open(t) })
}

func TestEpochsNeverRepeat(t *testing.T) {
	r := pgrepotest.Open(t)
	seen := map[uint32]bool{}
	for range 5 {
		e, err := r.NextEpoch(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		if e == 0 || e > runtime.MaxEpoch || seen[e] {
			t.Fatalf("epoch %d reused or out of range", e)
		}
		seen[e] = true
	}
}

func TestMigrationsAreIdempotent(t *testing.T) {
	r := pgrepotest.Open(t)
	// Opening again over the same schema must not reapply migrations.
	if err := r.Migrate(context.Background()); err != nil {
		t.Fatal(err)
	}
}
