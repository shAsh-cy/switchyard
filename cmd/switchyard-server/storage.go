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

// schema is every migration set of the server's database: the actors'
// storage and the API's tables, applied by one migrator under one lock.
func schema() []pgstore.MigrationSet {
	return []pgstore.MigrationSet{pgstore.StorageMigrations(), pgrepo.Migrations()}
}

// openDatabase returns the one connection pool that the actors' storage
// and the API's repositories share, nil without a database URL. The pool
// is built by pgstore.ParsePoolConfig, so every session has the
// durability and timeout settings the actors rely on. The migrations are
// applied first: as the schema owner through cfg.MigrateURL if it is set
// (migrateSchema), with the pool otherwise.
func openDatabase(ctx context.Context, cfg config) (*pgxpool.Pool, error) {
	if cfg.DatabaseURL == "" {
		return nil, nil
	}
	if err := migrateSchema(ctx, cfg); err != nil {
		return nil, err
	}
	pcfg, err := pgstore.ParsePoolConfig(cfg.DatabaseURL)
	if err != nil {
		return nil, fmt.Errorf("open database: %w", err)
	}
	pool, err := pgxpool.NewWithConfig(ctx, pcfg)
	if err != nil {
		return nil, fmt.Errorf("open database: %w", err)
	}
	if cfg.MigrateURL == "" {
		if err := pgstore.Migrate(ctx, pool, schema()...); err != nil {
			pool.Close()
			return nil, fmt.Errorf("open database: %w", err)
		}
	}
	return pool, nil
}

// actorStorageOn gives every actor a pgstore.Store in deploymentNamespace
// on pool, or, if pool is nil, its own memstore, for local runs: state is
// lost when the process exits. The caller closes pool.
func actorStorageOn(pool *pgxpool.Pool) actorStorage {
	if pool == nil {
		return memoryStorage()
	}
	storeFor := func(n core.NodeID) (core.Storage, error) {
		return pgstore.New(pool, deploymentNamespace, n), nil
	}
	return actorStorage{storeFor: storeFor, close: func() {}}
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
	api.RepairModel
	api.Pinger
	runtime.EpochSource
}

// memoryRepo adds an in-process epoch source to memrepo.
type memoryRepo struct {
	*memrepo.Repo
	*runtime.MemoryEpochs
}

// repositoryOn returns pgrepo on pool, or memrepo if pool is nil.
func repositoryOn(pool *pgxpool.Pool) repository {
	if pool == nil {
		return memoryRepo{Repo: memrepo.New(), MemoryEpochs: &runtime.MemoryEpochs{}}
	}
	return pgrepo.New(pool)
}

// migrateSchema applies every migration as the schema owner when
// cfg.MigrateURL is set, so that cfg.DatabaseURL can be a role without the
// right to change the schema. It does nothing otherwise.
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
	if err := pgstore.Migrate(ctx, pool, schema()...); err != nil {
		return fmt.Errorf("migrate: %w", err)
	}
	return nil
}
