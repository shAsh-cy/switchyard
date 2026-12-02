package memstore_test

import (
	"testing"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/memstore"
	"github.com/shAsh-cy/switchyard/internal/storagetest"
)

type backend struct{}

func (backend) Fresh(*testing.T) core.Storage                    { return memstore.New() }
func (backend) Reopen(_ *testing.T, s core.Storage) core.Storage { return s }

func TestConformance(t *testing.T) { storagetest.Run(t, backend{}) }
