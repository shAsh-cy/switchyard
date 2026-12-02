package pgstore

import (
	"fmt"

	"github.com/jackc/pgx/v5/pgxpool"
)

// DefaultStatementTimeout is the server-side statement_timeout that
// ParsePoolConfig sets when the connection string does not.
const DefaultStatementTimeout = "5s"

// sessionDefaults are the session settings the Store relies on. A value in
// the connection string takes precedence, except that durability must not be
// weakened there: see the package documentation.
var sessionDefaults = map[string]string{
	"statement_timeout":                   DefaultStatementTimeout,
	"idle_in_transaction_session_timeout": "30s",
	"synchronous_commit":                  "on",
}

// ParsePoolConfig parses a PostgreSQL connection string into a pool
// configuration and sets statement_timeout, an idle-in-transaction timeout,
// and synchronous_commit = on for every session, unless the connection
// string sets them.
func ParsePoolConfig(connString string) (*pgxpool.Config, error) {
	cfg, err := pgxpool.ParseConfig(connString)
	if err != nil {
		return nil, fmt.Errorf("pgstore: parse pool config: %w", err)
	}
	params := cfg.ConnConfig.RuntimeParams
	for name, value := range sessionDefaults {
		if _, ok := params[name]; !ok {
			params[name] = value
		}
	}
	return cfg, nil
}
