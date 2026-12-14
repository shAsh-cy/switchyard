package pgstore

import (
	"context"
	"errors"
	"fmt"
	"math"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/shAsh-cy/switchyard/internal/core"
)

// pageRows is the number of rows Load and Journal fetch per statement.
// Paging keeps every statement short, so recovery of a large store never
// runs into the statement timeout.
const pageRows = 512

// querier runs the read statements: the pool for a Store, the transaction
// of a Snapshot.
type querier interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
}

// reader reads one node's keys and journal in pages.
type reader struct {
	q         querier
	namespace int64
	node      int16
	// timeout is the client-side deadline of each page.
	timeout time.Duration
}

// Load visits every key of the node in ascending (Space, ID) order. Values
// are fresh copies that the visitor may keep. An error from visit is
// returned unchanged. A Store reads in pages without a snapshot across
// them, which is consistent because the Store's owner is the only writer
// and does not write while it loads. A Snapshot's stores read every page
// in its one snapshot.
func (s *reader) Load(visit func(k core.Key, v []byte) error) error {
	start := kvRow{space: -1, id: math.MinInt64}
	return eachPage(start, s.loadPage, func(r kvRow) error {
		return visit(core.Key{Space: core.Space(r.space), ID: decodeID(r.id)}, r.value)
	})
}

// Journal visits every journal record of the node in append order,
// numbered from 1. Records are fresh copies. An error from visit is
// returned unchanged.
func (s *reader) Journal(visit func(seq uint64, rec []byte) error) error {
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

// ErrReadOnly reports an Update on a store of a Snapshot.
var ErrReadOnly = errors.New("pgstore: snapshot stores are read-only")

// Snapshot reads the storage of any number of nodes as of one instant: one
// REPEATABLE READ READ ONLY transaction on one connection, so every page of
// every Load and Journal sees the same committed state while the actors
// keep writing. It is for readers outside the actors, such as the journal
// audit. A Snapshot is not safe for concurrent use; Close it to release
// the connection.
type Snapshot struct {
	tx      pgx.Tx
	timeout time.Duration
}

// BeginSnapshot starts a Snapshot on a connection of pool. The snapshot is
// taken by the first read.
func BeginSnapshot(ctx context.Context, pool *pgxpool.Pool) (*Snapshot, error) {
	tx, err := pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return nil, fmt.Errorf("pgstore: begin snapshot: %w", err)
	}
	return &Snapshot{tx: tx, timeout: DefaultReadTimeout}, nil
}

// Store returns a read-only core.Storage of node within namespace that
// reads through the snapshot. Its Update returns ErrReadOnly.
func (s *Snapshot) Store(namespace int64, node core.NodeID) core.Storage {
	return &snapshotStore{reader{q: s.tx, namespace: namespace, node: int16(node), timeout: s.timeout}}
}

// Close ends the snapshot's transaction and releases its connection.
func (s *Snapshot) Close(ctx context.Context) error {
	if err := s.tx.Rollback(ctx); err != nil && !errors.Is(err, pgx.ErrTxClosed) {
		return fmt.Errorf("pgstore: close snapshot: %w", err)
	}
	return nil
}

// snapshotStore is a node's storage as a Snapshot sees it.
type snapshotStore struct{ reader }

// Update implements core.Storage and always fails.
func (*snapshotStore) Update(*core.Batch) error { return ErrReadOnly }

// Prune implements core.Storage and always fails.
func (*snapshotStore) Prune() error { return ErrReadOnly }

// loadPageSQL reads the next page of keys after the cursor ($3, $4) in
// primary key order. The row comparison is an index condition on the
// primary key.
const loadPageSQL = `SELECT space, id, value FROM storage_kv
WHERE namespace = $1 AND node = $2 AND (space, id) > ($3, $4)
ORDER BY space, id
LIMIT $5`

// journalPageSQL reads the next page of journal records after seq $3.
const journalPageSQL = `SELECT seq, record FROM storage_journal
WHERE namespace = $1 AND node = $2 AND seq > $3
ORDER BY seq
LIMIT $4`

// kvRow is one storage_kv row as stored: id is the sign-flipped key ID.
type kvRow struct {
	value []byte
	id    int64
	space int16
}

// journalRow is one storage_journal row.
type journalRow struct {
	record []byte
	seq    int64
}

func (s *reader) loadPage(after kvRow) ([]kvRow, error) {
	ctx, cancel := context.WithTimeout(context.Background(), s.timeout)
	defer cancel()
	rows, err := s.q.Query(ctx, loadPageSQL, s.namespace, s.node, after.space, after.id, pageRows)
	if err != nil {
		return nil, fmt.Errorf("pgstore: load: %w", err)
	}
	page := make([]kvRow, 0, pageRows)
	var r kvRow
	_, err = pgx.ForEachRow(rows, []any{&r.space, &r.id, &r.value}, func() error {
		page = append(page, r)
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("pgstore: load: %w", err)
	}
	return page, nil
}

func (s *reader) journalPage(after journalRow) ([]journalRow, error) {
	ctx, cancel := context.WithTimeout(context.Background(), s.timeout)
	defer cancel()
	rows, err := s.q.Query(ctx, journalPageSQL, s.namespace, s.node, after.seq, pageRows)
	if err != nil {
		return nil, fmt.Errorf("pgstore: journal: %w", err)
	}
	page := make([]journalRow, 0, pageRows)
	var r journalRow
	_, err = pgx.ForEachRow(rows, []any{&r.seq, &r.record}, func() error {
		page = append(page, r)
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("pgstore: journal: %w", err)
	}
	return page, nil
}
