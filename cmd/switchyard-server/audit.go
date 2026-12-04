package main

import (
	"context"
	"errors"
	"fmt"
	"io"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/shAsh-cy/switchyard/internal/core"
	"github.com/shAsh-cy/switchyard/internal/core/ledger"
	"github.com/shAsh-cy/switchyard/internal/pgstore"
)

// Audit errors.
var (
	// errAuditNeedsDatabase reports an audit without durable storage.
	errAuditNeedsDatabase = errors.New("audit reads the banks' journals from PostgreSQL: set " + envDatabaseURL)
	// errAuditFailed reports that at least one journal failed verification.
	errAuditFailed = errors.New("audit failed")
)

// journalVerifier verifies one bank's journal hash chain.
type journalVerifier func(s core.Storage) error

// audit verifies every bank's journal and prints one line per bank.
func audit(ctx context.Context, getenv func(string) string, out io.Writer) error {
	cfg := config{DatabaseURL: getenv(envDatabaseURL)}
	if cfg.DatabaseURL == "" {
		return errAuditNeedsDatabase
	}
	stores, err := openSnapshotStorage(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer stores.close()
	return auditBanks(stores, ledger.VerifyJournal, out)
}

// openSnapshotStorage returns read-only stores of the deployment that all
// read one PostgreSQL snapshot, so a bank's journal and its balances are
// compared as of the same instant while the server keeps writing. It does
// not migrate: the audit only reads.
func openSnapshotStorage(ctx context.Context, url string) (actorStorage, error) {
	pcfg, err := pgstore.ParsePoolConfig(url)
	if err != nil {
		return actorStorage{}, fmt.Errorf("open audit snapshot: %w", err)
	}
	pool, err := pgxpool.NewWithConfig(ctx, pcfg)
	if err != nil {
		return actorStorage{}, fmt.Errorf("open audit snapshot: %w", err)
	}
	snap, err := pgstore.BeginSnapshot(ctx, pool)
	if err != nil {
		pool.Close()
		return actorStorage{}, fmt.Errorf("open audit snapshot: %w", err)
	}
	storeFor := func(n core.NodeID) (core.Storage, error) { return snap.Store(deploymentNamespace, n), nil }
	closeAll := func() {
		_ = snap.Close(context.WithoutCancel(ctx))
		pool.Close()
	}
	return actorStorage{storeFor: storeFor, close: closeAll}, nil
}

// auditBanks runs verify on each bank's storage.
func auditBanks(stores actorStorage, verify journalVerifier, out io.Writer) error {
	failed := false
	for i := range sandboxBanks {
		node := core.BankNode(i)
		s, err := stores.storeFor(node)
		if err == nil {
			err = verify(s)
		}
		if err != nil {
			failed = true
			_, _ = fmt.Fprintf(out, "%s: FAIL: %v\n", node, err)
			continue
		}
		_, _ = fmt.Fprintf(out, "%s: ok\n", node)
	}
	if failed {
		return errAuditFailed
	}
	return nil
}
