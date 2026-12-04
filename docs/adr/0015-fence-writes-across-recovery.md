# 0015 Writes are fenced across recovery

Status: accepted

Context: `Storage.Update` may return `ErrCrashed` with an unknown outcome
(ADR 0013). The actor is then discarded and rebuilt through `Recover`, which
reads whatever is durable. With PostgreSQL the write can still be running
when that happens: the driver closes the socket without cancelling the
statement, and the server finishes the transaction later. Nothing stopped
that late write from landing after the rebuilt actor had read the durable
state and acted on it. A reviewer reproduced one case in a unit test: a
`DebitVoid` tombstone whose commit outcome was unknown landed after the
rebuilt bank had reserved 2,500.00 INR for a late `DebitReserve`, leaving
the hold stranded (I7) and the switch `REVERSED` (I9). A switch write can
move a payment back to an earlier state the same way (I3, I5).

The simulator now models this fault: a storage crash can be a late write
that lands up to `Profile.LateMax` after `Update` returned. Without a fence,
unmutated code violated an invariant in 428 of crashy seeds 1 to 600 and
86 of swarm seeds 1 to 300 (I2, I5, I1, I8, I4, I6).

Decision: the storage contract (`core.Storage`) requires that a batch
written before a node's `Recover` never becomes durable after `Recover`
returns. Each store fences writes by generation:

- `Recover` starts a new generation of the node's store before it reads.
- A write carries the generation in which it was made, and it may become
  durable only while that generation is current.

So a late write either lands before the new generation starts, and the
rebuilt actor reads it, or it is discarded.

The simulator's write-ahead-log store implements this: `recover` increments
the store's generation and a held late write from an older generation is
dropped when it would land. Mutation M13 removes the fence. The in-memory
stores (`internal/memstore`, the `coretest` store) apply every `Update`
synchronously before it returns, so no write of theirs can outlive a
`Recover`; they satisfy the contract without a generation.

PostgreSQL (`internal/pgstore`) must provide the same guarantee:

- Keep one generation row per node, for example `node_generation(node,
  generation)`.
- At the start of `Recover`, before `Load`, commit a transaction that
  increments the node's generation and remember the new value.
- Begin every `Update` transaction by locking that row and checking it, for
  example `SELECT generation FROM node_generation WHERE node = $1 FOR
  UPDATE`, and roll back with `ErrCrashed` if it differs from the
  remembered value. Because the late transaction holds the row lock until
  it ends, the increment in `Recover` waits for it: the late write either
  commits before the increment, and `Load` sees it, or it finds a newer
  generation and rolls back.
- Reads in `Load` and `Journal` run after the increment commits.

Rejected:

- Cancelling the statement on a lost connection. Cancellation is best
  effort and can itself be lost.
- Waiting a fixed time before `Recover`. No bound on a stuck statement
  exists, and it would make safety depend on clocks.
- Relying on the bank journal's sequence key. It rejects only late batches
  that append postings, not state, inbox, or outbox writes.

Consequence: every `Update` in PostgreSQL takes one extra row lock per
node. Group commit already serialises an actor's writes, so the lock is
uncontended outside recovery.
