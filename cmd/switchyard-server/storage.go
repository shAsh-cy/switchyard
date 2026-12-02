package main

import (
	"context"
	"errors"
	"fmt"
	"sync"

	"github.com/shAsh-cy/switchyard/internal/api"
	"github.com/shAsh-cy/switchyard/internal/api/memrepo"
	"github.com/shAsh-cy/switchyard/internal/api/pgrepo"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/memstore"
	"github.com/shAsh-cy/switchyard/internal/runtime"
)

// errPGStoreNotWired reports that the PostgreSQL actor storage is not yet
// plugged into openActorStorage.
var errPGStoreNotWired = errors.New("PostgreSQL actor storage (internal/pgstore) is not wired into the server yet")

// actorStorage provides each actor's core.Storage.
type actorStorage struct {
	storeFor runtime.StoreFor
	close    func()
}

// openActorStorage is the seam where the PostgreSQL core.Storage of
// internal/pgstore plugs in. Without a database URL every actor gets a
// memstore, for local runs: state is lost when the process exits.
//
// PGSTORE SEAM: when SWITCHYARD_DATABASE_URL is set, open one pgstore.Store
// per node here (sharing one pool) and return them through storeFor.
func openActorStorage(_ context.Context, cfg config) (actorStorage, error) {
	if cfg.DatabaseURL != "" {
		return actorStorage{}, errPGStoreNotWired
	}
	var mu sync.Mutex
	stores := map[core.NodeID]*memstore.Store{}
	storeFor := func(n core.NodeID) (core.Storage, error) {
		mu.Lock()
		defer mu.Unlock()
		s, ok := stores[n]
		if !ok {
			s = memstore.New()
			stores[n] = s
		}
		return s, nil
	}
	return actorStorage{storeFor: storeFor, close: func() {}}, nil
}

// repository is every repository the API and the runtime need.
type repository interface {
	api.SandboxRepo
	api.KeyRepo
	api.AccountRepo
	api.PaymentRepo
	api.IdempotencyRepo
	api.ReadModel
	api.Pinger
	runtime.EpochSource
}

// memoryRepo adds an in-process epoch source to memrepo.
type memoryRepo struct {
	*memrepo.Repo
	*runtime.MemoryEpochs
}

// openRepository opens pgrepo when a database URL is set, memrepo
// otherwise.
func openRepository(ctx context.Context, cfg config, opt pgrepo.Options) (repository, func(), error) {
	if cfg.DatabaseURL == "" {
		return memoryRepo{Repo: memrepo.New(), MemoryEpochs: &runtime.MemoryEpochs{}}, func() {}, nil
	}
	r, err := pgrepo.Open(ctx, cfg.DatabaseURL, opt)
	if err != nil {
		return nil, nil, fmt.Errorf("open repository: %w", err)
	}
	return r, r.Close, nil
}
