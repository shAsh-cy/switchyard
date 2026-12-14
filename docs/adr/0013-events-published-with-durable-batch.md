# 0013 Events are published with the batch that makes them durable

Status: accepted

Context: the first protocol implementation observed postings and transitions
after `Storage.Update` returned nil. A commit can become durable even though
`Update` returns `ErrCrashed`: the node crashes after the write reaches the
log. In that case the ledger contained postings that no observer had seen, so
the incremental invariant checkers' mirror ledgers diverged from the real
ones and the full-scan auditors reported false violations. A randomised
fault test in `internal/core` found this.

Decision: actors stage events in the `core.Batch` with `Batch.Emit`. Events
are published if and only if the batch became durable. The simulator's WAL
store knows the true outcome of a crashed write and publishes the events
itself. The production runtime runs every actor through group commit
(`internal/groupcommit`, ADR 0018): the group stages the events with the
step's other observations and releases them only after the group's write
returns nil. `core.Publishing`, which publishes when `Update` returns nil,
serves an environment that does neither; only tests use it. Messages are still sent only after a
successful `Update`; after a durable-but-crashed commit the outbox (switch)
and the inbox (banks) repair delivery on restart.

Rejected:

- Requiring `ErrCrashed` to mean "not applied". Real databases cannot promise
  this when a connection drops during `COMMIT`, and the simulator must model
  that case.
- Reconciling the checkers from bank journals after each crash. It would make
  the checkers depend on storage formats and would not cover switch and PSP
  transitions.

Consequence for the production runtime: when a PostgreSQL commit's outcome
is unknown, its events are not published, so the audit trail can miss a
transition that did happen. The trail is advisory; the ledger journal remains
the record of truth, and `switchyard-server audit` verifies it.
