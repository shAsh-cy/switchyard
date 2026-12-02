package memrepo_test

import (
	"testing"

	"github.com/shAsh-cy/switchyard/internal/api/memrepo"
	"github.com/shAsh-cy/switchyard/internal/api/repotest"
)

func TestConformance(t *testing.T) {
	repotest.Run(t, func(*testing.T) repotest.Repo { return memrepo.New() })
}
