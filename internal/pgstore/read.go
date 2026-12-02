package pgstore

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"
)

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

func (s *Store) loadPage(after kvRow) ([]kvRow, error) {
	ctx, cancel := context.WithTimeout(context.Background(), s.readTimeout)
	defer cancel()
	rows, err := s.pool.Query(ctx, loadPageSQL, s.namespace, s.node, after.space, after.id, pageRows)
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

func (s *Store) journalPage(after journalRow) ([]journalRow, error) {
	ctx, cancel := context.WithTimeout(context.Background(), s.readTimeout)
	defer cancel()
	rows, err := s.pool.Query(ctx, journalPageSQL, s.namespace, s.node, after.seq, pageRows)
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
