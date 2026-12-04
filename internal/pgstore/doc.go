// Package pgstore implements core.Storage on PostgreSQL with pgx. One
// Store serves one actor, identified by a namespace and a node, on a pool
// shared by many Stores. A namespace is one independent deployment, for
// example one simulator seed in a parity test or the sandbox server.
//
// # Layout
//
// storage_kv holds every key as (namespace, node, space, id, value), with the
// primary key in Load order. storage_journal holds the append-only journal as
// (namespace, node, seq, record), with seq counting from 1 per node.
// storage_node holds each node's writer generation. All are created by the
// embedded migrations that Migrate applies.
//
// # Update
//
// Update reduces a batch to the last operation per key and sends it as one
// statement with binary parameters, preceded in the same pipeline by the
// generation check described under Fencing: one implicit transaction in one
// network round trip, with no describe or prepare step. The pool may ping a
// connection that has been idle for more than a second before handing it
// out; that ping is the only other round trip. A statement the server
// rejects was rolled back. A failure after the statement was sent, such as
// a lost connection, leaves the outcome unknown and is reported as a wrapped
// core.ErrCrashed, so the actor restarts and recovers from what is durable.
//
// # Fencing
//
// pgx closes the socket when a deadline passes and does not wait for the
// server, so a transaction whose Update reported ErrCrashed can still be
// running on the server and commit later, after the rebuilt actor has
// loaded its state. Store.Fence prevents that: it increments the node's
// generation in storage_node, and every Update first share-locks that row
// on the condition that it still holds the Store's generation, failing with
// ErrFenced otherwise. The increment waits for every transaction holding
// the share lock, so after Fence returns, each earlier transaction has
// either committed or can no longer commit. The runtime calls Fence before
// every recovery. It costs one round trip per recovery and none per Update,
// as the check is pipelined with the batch's statement.
//
// # Durability
//
// Update returns nil only after the server reports the commit. That makes
// the batch durable only with fsync = on and synchronous_commit = on (or
// remote_write, remote_apply). ParsePoolConfig sets synchronous_commit = on
// per session unless the connection string overrides it; never override it
// with off or local in production.
//
// # Roles
//
// Migrations run as the schema owner. The journal is append-only: a trigger
// rejects UPDATE, DELETE, and TRUNCATE on storage_journal, and the migration
// revokes those privileges from PUBLIC. In production the application
// connects as a separate role with only the privileges it needs:
//
//	CREATE ROLE switchyard_app LOGIN PASSWORD '...';
//	GRANT USAGE ON SCHEMA public TO switchyard_app;
//	GRANT SELECT, INSERT, UPDATE, DELETE ON storage_kv TO switchyard_app;
//	GRANT SELECT, INSERT ON storage_journal TO switchyard_app;
//	GRANT SELECT, INSERT, UPDATE ON storage_node TO switchyard_app;
//
// The application role must not own the tables, because an owner can drop
// the trigger.
package pgstore

import "github.com/jackc/pgx/v5/pgxpool"

// Pool is the connection pool type every Store shares.
type Pool = pgxpool.Pool
