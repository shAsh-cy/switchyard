package pgstore

import (
	"context"
	"errors"
	"fmt"
	"math"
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

// pageRows is the number of rows Load and Journal fetch per statement.
// Paging keeps every statement short, so recovery of a large store never
// runs into the statement timeout.
const pageRows = 512

// Store is a core.Storage for one actor, identified by (namespace, node),
// on a shared pool. Many Stores, for different nodes and namespaces, may
// share one pool and one database. The Store must be the only writer of its
// (namespace, node). Its only state is its fencing generation (see Fence),
// so a new Store for the same pair continues where the previous one stopped
// and fences it off.
type Store struct {
	pool          *pgxpool.Pool
	namespace     int64
	node          int16
	updateTimeout time.Duration
	readTimeout   time.Duration
	// generation is the node generation this Store writes as, 0 until its
	// first Fence.
	generation atomic.Int64
}

// ErrFenced reports an Update refused because a later Fence of the same
// node, by this Store or another, replaced the generation it was writing
// as. The batch was not applied.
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
	return func(s *Store) { s.readTimeout = d }
}

// New returns the Store of node within namespace. The pool should come from
// ParsePoolConfig, and Migrate must have run against its database.
func New(pool *pgxpool.Pool, namespace int64, node core.NodeID, opts ...Option) *Store {
	s := &Store{
		pool:          pool,
		namespace:     namespace,
		node:          int16(node),
		updateTimeout: DefaultUpdateTimeout,
		readTimeout:   DefaultReadTimeout,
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
// applied; ErrFenced means a later generation has taken over the node.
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
		return fmt.Errorf("pgstore: update not applied: %w: %w", ErrFenced, err)
	}
	if errors.As(err, &pgErr) || pgconn.SafeToRetry(err) {
		return fmt.Errorf("pgstore: update not applied: %w", err)
	}
	return fmt.Errorf("pgstore: update outcome unknown: %w: %w", core.ErrCrashed, err)
}

// Load visits every key of the node in ascending (Space, ID) order. Values
// are fresh copies that the visitor may keep. An error from visit is
// returned unchanged. Load reads in pages without a snapshot across them,
// which is consistent because the Store's owner is the only writer and does
// not write while it loads.
func (s *Store) Load(visit func(k core.Key, v []byte) error) error {
	start := kvRow{space: -1, id: math.MinInt64}
	return eachPage(start, s.loadPage, func(r kvRow) error {
		return visit(core.Key{Space: core.Space(r.space), ID: decodeID(r.id)}, r.value)
	})
}

// Journal visits every journal record of the node in append order,
// numbered from 1. Records are fresh copies. An error from visit is
// returned unchanged.
func (s *Store) Journal(visit func(seq uint64, rec []byte) error) error {
	return eachPage(journalRow{}, s.journalPage, func(r journalRow) error {
		return visit(uint64(r.seq), r.record)
	})
}

// eachPage fetches pages after start until a short page, passing every row
// to visit. Errors from fetch are wrapped by fetch; errors from visit are
// returned unchanged.
func eachPage[R any](start R, fetch func(after R) ([]R, error), visit func(R) error) error {
	after := start
	for {
		page, err := fetch(after)
		if err != nil {
			return err
		}
		for _, r := range page {
			if err := visit(r); err != nil {
				return err
			}
		}
		if len(page) < pageRows {
			return nil
		}
		after = page[len(page)-1]
	}
}
