# 0026 One connection pool and one migrator for the server's database

Status: accepted; implemented in `internal/pgstore` (`Migrate`,
`MigrationSet`), `internal/api/pgrepo` (`New`, `Migrations`), and
`cmd/switchyard-server/storage.go`.

Context: the server opened two pgx pools on the same database, one for the
actors' storage and one for the API's repositories. Only the first was
built by `pgstore.ParsePoolConfig`, so the API's sessions ran without its
explicit `synchronous_commit = on` and idle-in-transaction timeout, and the
process held twice the connections it needed. The two packages also had
two migration runners: pgstore's, which applies its migrations in one
transaction under one advisory lock and refuses a database that records a
version it does not know, and pgrepo's, which applied each migration in its
own transaction under another lock and never refused a newer database. A
server started on a database migrated by a newer binary would run against
a schema it does not know.

Decision:

- One pool. `cmd/switchyard-server` builds a single pool with
  `pgstore.ParsePoolConfig` and injects it into every `pgstore.Store` and
  into `pgrepo.New`. pgrepo no longer parses a URL or opens a pool, and
  the composition root closes the pool once, after the actors, the
  read-model writer, and the cleanup task have stopped. The pool has
  pgxpool's default size unless the URL sets `pool_max_conns`.
- One migrator. `pgstore.Migrate(ctx, pool, sets...)` applies migration
  sets in order, all in one transaction under the advisory lock
  `0x53575944`. Each set is a directory of `NNN_name.sql` files and its own
  ledger table `(version bigint, name text, applied_at)`, so each
  component numbers its migrations from 1 independently, and for each set
  the migrator refuses a ledger that records a version above the set's
  last. The server applies `pgstore.StorageMigrations()` (ledger
  `schema_migrations`, unchanged) and `pgrepo.Migrations()` (ledger
  `api_schema_migrations`), as the schema owner when
  `SWITCHYARD_MIGRATE_DATABASE_URL` is set.
- Existing databases. No applied migration is renumbered or renamed.
  pgstore's ledger already has the migrator's format. pgrepo's earlier
  ledger, `api_migrations`, named each applied migration by its file name
  without `.sql` (`001_init`); the API set's `Adopt` statement copies those
  rows into `api_schema_migrations` with the version parsed from the name,
  then drops `api_migrations`, inside the migration transaction. Migration
  004 is the first that the new migrator applies on such a database.
  `TestMigrateUpgradesAnEarlierLedger` builds the schema as the previous
  binary left it and checks the upgrade, a second run, and the refusal of
  a newer ledger.

Consequences:

- Every session of the server, the API's included, has
  `synchronous_commit = on`, the statement timeout, and the
  idle-in-transaction timeout, unless the connection string sets them.
- Migrations of both components commit or roll back together, and two
  servers starting at once serialise on one lock.
- Rolling back to a binary from before this change on a migrated database
  fails at start: its pgrepo runner finds no `api_migrations` and tries
  to apply `001_init` again. Rolling back needs a database reset
  (docs/DEPLOY.md, Retention and reset), which is acceptable for fake money.
- The actors and the API now compete for one pool's connections. A
  repository call holds a connection for one statement or one pipelined
  batch, and no caller holds one connection while waiting for another.
