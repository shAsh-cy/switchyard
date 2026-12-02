package pgstore

import (
	"context"
	"errors"
	"fmt"
	"math"
	"time"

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
// (namespace, node); it holds no state of its own, so a new Store for the
// same pair continues where the previous one stopped.
type Store struct {
	pool          *pgxpool.Pool
	namespace     int64
	node          int16
	updateTimeout time.Duration
	readTimeout   time.Duration
}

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

// Update applies b as one statement, which is one transaction sent in one
// network round trip. When it returns nil the batch is committed with the
// server's synchronous_commit setting, which ParsePoolConfig sets to on.
// When the commit's outcome is unknown, for example because the connection
// was lost after the statement was sent, the error wraps core.ErrCrashed.
// Any other error means the batch was not applied.
func (s *Store) Update(b *core.Batch) error {
	if b.Len() == 0 {
		return nil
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
	_, err = conn.Conn().PgConn().ExecParams(ctx, updateSQL, params, updateParamOIDs, binaryFormat, nil).Close()
	if err != nil {
		return commitError(err)
	}
	return nil
}

// commitError classifies a failed update statement. The server reports an
// error only for a statement it rolled back, and an error raised before any
// byte was sent cannot have applied anything. Every other failure, such as a
// connection lost or a deadline reached while waiting for the reply, leaves
// the outcome unknown.
func commitError(err error) error {
	var pgErr *pgconn.PgError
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
