package main

import (
	"context"
	"fmt"
	"sync"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/shAsh-cy/switchyard/internal/api"
	"github.com/shAsh-cy/switchyard/internal/api/memrepo"
	"github.com/shAsh-cy/switchyard/internal/api/pgrepo"
	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/memstore"
	"github.com/shAsh-cy/switchyard/internal/pgstore"
	"github.com/shAsh-cy/switchyard/internal/runtime"
)

// deploymentNamespace is the pgstore namespace of the sandbox server's
// actors. One database holds one deployment; audit reads the same
// namespace.
const deploymentNamespace int64 = 1

// actorStorage provides each actor's core.Storage.
type actorStorage struct {
	storeFor runtime.StoreFor
	close    func()
}

// openActorStorage opens the actors' storage. With a database URL every
// actor gets a pgstore.Store in deploymentNamespace on one shared pool, and
// the pgstore migrations are applied first unless cfg.MigrateURL is set, in
// which case migrateSchema has applied them. Without one every actor gets a
// memstore, for local runs: state is lost when the process exits.
func openActorStorage(ctx context.Context, cfg config) (actorStorage, error) {
	if cfg.DatabaseURL == "" {
		return memoryStorage(), nil
	}
	pcfg, err := pgstore.ParsePoolConfig(cfg.DatabaseURL)
	if err != nil {
		return actorStorage{}, fmt.Errorf("open actor storage: %w", err)
	}
	pool, err := pgxpool.NewWithConfig(ctx, pcfg)
	if err != nil {
		return actorStorage{}, fmt.Errorf("open actor storage: %w", err)
	}
	if cfg.MigrateURL == "" {
		if err := pgstore.Migrate(ctx, pool); err != nil {
			pool.Close()
			return actorStorage{}, fmt.Errorf("open actor storage: %w", err)
		}
	}
	storeFor := func(n core.NodeID) (core.Storage, error) {
		return pgstore.New(pool, deploymentNamespace, n), nil
	}
	return actorStorage{storeFor: storeFor, close: pool.Close}, nil
}

// memoryStorage gives every actor its own memstore, kept across rebuilds.
func memoryStorage() actorStorage {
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
	return actorStorage{storeFor: storeFor, close: func() {}}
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
	opt.SkipMigrate = cfg.MigrateURL != ""
	r, err := pgrepo.Open(ctx, cfg.DatabaseURL, opt)
	if err != nil {
		return nil, nil, fmt.Errorf("open repository: %w", err)
	}
	return r, r.Close, nil
}

// migrateSchema applies the pgstore and pgrepo migrations as the schema
// owner when cfg.MigrateURL is set, so that cfg.DatabaseURL can be a role
// without the right to change the schema. It does nothing otherwise.
func migrateSchema(ctx context.Context, cfg config) error {
	if cfg.MigrateURL == "" || cfg.DatabaseURL == "" {
		return nil
	}
	pcfg, err := pgstore.ParsePoolConfig(cfg.MigrateURL)
	if err != nil {
		return fmt.Errorf("migrate: %w", err)
	}
	pool, err := pgxpool.NewWithConfig(ctx, pcfg)
	if err != nil {
		return fmt.Errorf("migrate: %w", err)
	}
	defer pool.Close()
	if err := pgstore.Migrate(ctx, pool); err != nil {
		return fmt.Errorf("migrate: %w", err)
	}
	r, err := pgrepo.Open(ctx, cfg.MigrateURL, pgrepo.Options{})
	if err != nil {
		return fmt.Errorf("migrate: %w", err)
	}
	r.Close()
	return nil
}
