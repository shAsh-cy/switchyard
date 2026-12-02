// Package pgstore implements core.Storage on PostgreSQL with pgx. One
// Store serves one actor; Update runs as one transaction sent as a single
// batched round trip. Schema migrations are embedded in the binary.
package pgstore

import "github.com/jackc/pgx/v5/pgxpool"

// Pool is the connection pool type every Store shares.
type Pool = pgxpool.Pool
