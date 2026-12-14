package pgstore

import (
	"context"
	"errors"
	"fmt"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// Default client-side deadlines. The update deadline is longer than the
// server-side DefaultStatementTimeout, so a slow commit is normally
// cancelled by the server, which reports a known outcome, rather than by the
// client, which cannot know whether the commit happened.
const (
	DefaultUpdateTimeout = 10 * time.Second
	DefaultReadTimeout   = 10 * time.Second
)

// Store is a core.Storage for one actor, identified by (namespace, node),
// on a shared pool. Many Stores, for different nodes and namespaces, may
// share one pool and one database. The Store must be the only writer of its
// (namespace, node). Its only state is its fencing generation (see Fence),
// so a new Store for the same pair continues where the previous one stopped
// and fences it off.
type Store struct {
	reader
	pool          *pgxpool.Pool
	updateTimeout time.Duration
	// generation is the node generation this Store writes as, 0 until its
	// first Fence.
	generation atomic.Int64
}

// ErrFenced reports an Update refused because a later Fence of the same
// node, by this Store or another, replaced the generation it was writing
// as. The batch was not applied, but the error also wraps core.ErrCrashed:
// the writer is stale and its actor must be discarded and rebuilt.
var ErrFenced = errors.New("pgstore: writer fenced by a newer generation")

// fencedCode is the SQLSTATE that storage_check_generation raises.
const fencedCode = "SYF01"

// Option configures a Store.
type Option func(*Store)

// WithUpdateTimeout sets the client-side deadline of one Update.
func WithUpdateTimeout(d time.Duration) Option {
	return func(s *Store) { s.updateTimeout = d }
}

// WithReadTimeout sets the client-side deadline of each page that Load and
// Journal fetch.
func WithReadTimeout(d time.Duration) Option {
	return func(s *Store) { s.timeout = d }
}

// New returns the Store of node within namespace. The pool should come from
// ParsePoolConfig, and Migrate must have run against its database.
func New(pool *pgxpool.Pool, namespace int64, node core.NodeID, opts ...Option) *Store {
	s := &Store{
		reader:        reader{q: pool, namespace: namespace, node: int16(node), timeout: DefaultReadTimeout},
		pool:          pool,
		updateTimeout: DefaultUpdateTimeout,
	}
	for _, o := range opts {
		o(s)
	}
	return s
}

// Fence makes this Store the node's only writer: it increments the node's
// generation and writes as the new one from then on. The increment waits
// for every transaction of an earlier generation that has passed its
// generation check, so such a transaction is durable or rolled back before
// Fence returns; one that has not yet passed the check fails with
// ErrFenced. Call Fence before loading the node's state to recover it, so
// that no batch written before the recovery can become durable after it.
// Fence is one round trip.
//
// Update fences a Store that has never been fenced, so a Store used without
// Fence still writes as a generation of its own, but only a Fence before
// Load gives the guarantee above.
func (s *Store) Fence() error {
	ctx, cancel := context.WithTimeout(context.Background(), s.updateTimeout)
	defer cancel()
	var gen int64
	if err := s.pool.QueryRow(ctx, fenceSQL, pgx.QueryExecModeExec, s.namespace, s.node).Scan(&gen); err != nil {
		return fmt.Errorf("pgstore: fence: %w", err)
	}
	s.generation.Store(gen)
	return nil
}

// Update applies b as one transaction sent in one network round trip: the
// generation check of Fence and the batch's statement, pipelined before a
// single Sync, so they commit or fail together. When it returns nil the
// batch is committed with the server's synchronous_commit setting, which
// ParsePoolConfig sets to on. When the commit's outcome is unknown, for
// example because the connection was lost after the statement was sent,
// the error wraps core.ErrCrashed. Any other error means the batch was not
// applied, except ErrFenced, which means a later generation has taken over
// the node and also wraps core.ErrCrashed.
func (s *Store) Update(b *core.Batch) error {
	if b.Len() == 0 {
		return nil
	}
	if s.generation.Load() == 0 {
		if err := s.Fence(); err != nil {
			return fmt.Errorf("pgstore: update not applied: %w", err)
		}
	}
	args := collapse(b)
	ctx, cancel := context.WithTimeout(context.Background(), s.updateTimeout)
	defer cancel()
	conn, err := s.pool.Acquire(ctx)
	if err != nil {
		return fmt.Errorf("pgstore: update: acquire connection: %w", err)
	}
	defer conn.Release()
	params, err := args.encode(conn.Conn().TypeMap(), s.namespace, s.node)
	if err != nil {
		return fmt.Errorf("pgstore: update: encode: %w", err)
	}
	check, err := encodeCheck(conn.Conn().TypeMap(), params, s.generation.Load())
	if err != nil {
		return fmt.Errorf("pgstore: update: encode: %w", err)
	}
	var batch pgconn.Batch
	batch.ExecParams(checkGenerationSQL, check, checkParamOIDs, binaryFormat, nil)
	batch.ExecParams(updateSQL, params, updateParamOIDs, binaryFormat, nil)
	if _, err := conn.Conn().PgConn().ExecBatch(ctx, &batch).ReadAll(); err != nil {
		return commitError(err)
	}
	return nil
}

// commitError classifies a failed update. The server reports an error only
// for a transaction it rolled back, and an error raised before any byte was
// sent cannot have applied anything. Every other failure, such as a
// connection lost or a deadline reached while waiting for the reply, leaves
// the outcome unknown.
func commitError(err error) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == fencedCode {
		return fmt.Errorf("pgstore: update not applied: %w: %w: %w", ErrFenced, core.ErrCrashed, err)
	}
	if errors.As(err, &pgErr) || pgconn.SafeToRetry(err) {
		return fmt.Errorf("pgstore: update not applied: %w", err)
	}
	return fmt.Errorf("pgstore: update outcome unknown: %w: %w", core.ErrCrashed, err)
}

// Prune implements core.Storage. It has nothing to do: the Update that
// deletes a key removes its row in the same transaction, so Load never
// reads it again, and PostgreSQL's autovacuum makes the dead row's space
// reusable, as it does for the row versions every overwrite leaves. The
// journal is never pruned (docs/adr/0021-prune-settled-records.md).
func (*Store) Prune() error { return nil }
