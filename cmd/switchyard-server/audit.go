package main

import (
	"context"
	"errors"
	"fmt"
	"io"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// Audit errors.
var (
	// errVerifierNotWired reports that the journal verifier is not plugged
	// in yet.
	errVerifierNotWired = errors.New("journal verification is not wired: waiting for ledger.VerifyJournal")
	// errAuditNeedsDatabase reports an audit without durable storage.
	errAuditNeedsDatabase = errors.New("audit reads the banks' journals from PostgreSQL: set " + envDatabaseURL)
	// errAuditFailed reports that at least one journal failed verification.
	errAuditFailed = errors.New("audit failed")
)

// journalVerifier verifies one bank's journal hash chain.
type journalVerifier func(s core.Storage) error

// LEDGER SEAM: return ledger.VerifyJournal here once internal/core/ledger
// provides it.
func newJournalVerifier() (journalVerifier, error) {
	return nil, errVerifierNotWired
}

// audit verifies every bank's journal and prints one line per bank.
func audit(ctx context.Context, getenv func(string) string, out io.Writer) error {
	cfg := config{DatabaseURL: getenv(envDatabaseURL)}
	if cfg.DatabaseURL == "" {
		return errAuditNeedsDatabase
	}
	verify, err := newJournalVerifier()
	if err != nil {
		return err
	}
	stores, err := openActorStorage(ctx, cfg)
	if err != nil {
		return err
	}
	defer stores.close()
	return auditBanks(stores, verify, out)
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
