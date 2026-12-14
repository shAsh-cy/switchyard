# Design

## Architecture

```text
                    +--------------------------------------------+
                    |               internal/core                |
                    |  contracts: Message, Event, Storage, Clock |
                    |  actors: psp, switching, bank (+ ledger)   |
                    +--------------------------------------------+
                         ^                ^                 ^
                         | same code      |                 |
       +-----------------+--+   +---------+--------+   +----+------------------+
       | internal/sim       |   | cmd/switchyard-  |   | internal/runtime      |
       | seeded event loop, |   | wasm             |   | real clock, mailboxes |
       | faults, WAL store, |   | sim in a Web     |   | group commit, HMAC    |
       | workload, swarm    |   | Worker           |   | transport             |
       +--------------------+   +------------------+   +-----------------------+
                 |                       |                        |
       +---------+----------+   +--------+---------+   +----------+------------+
       | internal/invariant |   | web/ recorder UI |   | internal/pgstore      |
       | internal/trace     |   | (React, Canvas)  |   | internal/api          |
       | cmd/switchyard-sim |   |                  |   | cmd/switchyard-server |
       +--------------------+   +------------------+   +-----------------------+
```

The protocol lives once, in `internal/core`. It depends only on its own
interfaces. Three environments supply implementations of those interfaces:

1. The simulator (`internal/sim`): virtual time, a seeded fault-injecting
   network, a write-ahead-log store that can tear its last record, skewed and
   jumping clocks, node crashes, and a payment workload.
2. The browser: the same simulator compiled to WebAssembly and run in Web
   Workers, so any seed replays visually.
3. The production runtime (`internal/runtime`): a real clock, in-process
   mailboxes, HMAC-authenticated links, and PostgreSQL storage with group
   commit.

Invariant checkers, the trace recorder, and the production audit trail are
all `core.Observer`s. Core reports events and does not know which observers
are attached.

## Execution model

Every actor is a single-threaded state machine with three entry points:
`Recover`, `Handle(message)`, and `Fire(timer)`. A step reads in-memory
state, decides, writes state, outbox, inbox, and ledger postings in one
`Storage.Update`, and only after that returns sends messages and reports
events. Actors never read storage on the hot path: they rebuild in-memory
state from `Storage.Load` in `Recover`.

## Why simulation results transfer to the PostgreSQL runtime

The simulator is only evidence about the production system if the two run
the same code under the same execution model. Four properties make that true:

1. **Same code.** The runtime constructs the same `psp`, `switching`, and
   `bank` actors through the same `core.Factory` functions. There is no
   second implementation of any protocol rule.
2. **Same concurrency model.** The runtime processes events for one actor
   strictly serially, exactly like the simulator. Throughput comes from
   running different actors in parallel and from group commit, never from
   concurrency inside an actor. So every interleaving the runtime can
   produce is an interleaving of whole actor steps, which is the space the
   simulator explores.
3. **Same storage contract.** Both the write-ahead-log store and
   `pgstore` implement `core.Storage` and pass the same conformance suite
   (`internal/storagetest`). The state hash covers storage contents, and a
   corpus of seeds run with either backend produces the same hash. That
   parity is measured only with storage faults restricted to crashes before
   the write (`sim.StorageFaultsBeforeCommit`), because the simulator can
   tear or delay only its own write-ahead log; torn, after-commit, and late
   writes are exercised on the write-ahead log alone.
4. **Faults are a superset.** The simulator injects loss, duplication,
   reordering, partitions (which also lose messages in flight), crashes
   before, during, and after commits, torn writes, late writes that land
   after the node restarted (ADR 0015 requires every store to fence them;
   pgstore does so with a per-node generation checked by every Update), and
   clock offsets, drift, and jumps within the bounds
   in CONTRIBUTING.md rule 4. The runtime's real failure modes
   (a lost connection mid-commit, a process restart, a slow clock) map onto
   these: a commit with an unknown outcome surfaces as `core.ErrCrashed`, and
   the actor is rebuilt from what is durable.

Group commit preserves the "effects after commit" rule: the runtime drains up
to 64 events for an actor, merges their `Storage.Update` batches into one
PostgreSQL transaction, and holds every message and event produced by those
steps until the transaction commits. If it fails, the held effects are
dropped and the actor is rebuilt. The batching is the deterministic package
`internal/groupcommit`: each runtime drain is one of its groups, with the
node releasing the committed effects to the transport, the observers, and
the wall-clock timers, so only the mailbox and the timers are specific to
the runtime. The simulator runs the same package: the swarm profile
groups on about half of its seeds (`--group on` forces it), with up to 64
inputs per group, every storage fault applying to the group's one record,
and a crash dropping the whole group (ADR 0018). Mutation M17, which
releases a group's messages before its write, shows that the searches
catch a batching bug.

What does not transfer: performance, and failure modes outside the model
(for example PostgreSQL silently losing an acknowledged commit, or memory
corruption). The simulator checks the protocol and its use of the storage
contract, not PostgreSQL itself.

## Hard decisions

### One flat message type, one flat event type

See ADR 0005. Rejected: a Go type per message kind behind an interface,
because it boxes values on the hot path and needs a type switch in every
consumer.

### Storage as a batched key-value store plus journal

See ADR 0004. Rejected: a closure-based transaction API (allocates, invites
reads inside transactions) and a relational schema in the core contract
(leaks layout into the protocol).

### The PSP polls, and the switch pushes a hint

See ADR 0016, which supersedes ADR 0006. The PSP polls `Status` until it
holds a terminal status; that is what guarantees it learns the outcome. The
switch also sends the terminal status once, after the commit that makes it
durable, without an outbox entry. Rejected: a reliable push, which would add
a second outstanding request per transaction and another state to fence.

### Completion is reported when it is decided

See ADR 0024. The switch reports `COMPLETED` from `CREDIT_POSTED`, whose
only exit is `COMPLETED`, so the client hears the outcome after seven
sequential durable commits instead of nine; the debit's commit follows as
cleanup. The API's trail, read model, and repair take the outcome from the
same transition, so no reader sees a terminal status change. Rejected:
reporting at `CREDIT_UNCERTAIN` (the credit may still be cancelled, mutation
M19), and committing the debit before the credit (a declined credit would
need a refund path).

### One idempotency layer, the one the simulator checks

The HTTP API keeps no idempotency state. Every payment request, repeats
included, goes to the PSP, whose per-key record (PROTOCOL.md §6) decides
whether it starts a payment, answers with an existing one, or is refused.
See ADR 0019. Rejected: a lease per key in the API's database, which the
simulator could not run, whose takeover depended on a wall clock, and which
the PSP record already had to back up for safety.

### Deadlines lead only to tombstone-protected paths

Clocks may be arbitrarily wrong, so a deadline may fire too early. Every
deadline therefore moves a transaction to a path whose safety does not
depend on the deadline being right: the reserve deadline leads to a void
(guarded by the debit tombstone), and the credit deadline leads to a cancel
(guarded by the credit tombstone, or answered `ALREADY_CREDITED`). A wrong
clock costs latency, never money (rule R4).

### No timestamp window on message authentication

Every handler is idempotent, so replaying an authentic message is harmless.
A timestamp window would make liveness depend on clocks. Rejected.

### Determinism enforced by a linter, not by convention

`tools/detlint` and a depguard allowlist forbid goroutines, channels,
`select`, `time`, `math/rand`, floats, and map ranges in core and sim.
Rejected: relying on review, because one stray map range silently breaks
seed replay and would only be noticed much later.

### Mutations compiled out of production

`mutation.Set` is an empty struct whose `Has` returns constant false unless
the binary is built with the `mutation` tag. The server is built without it,
and a test asserts that. Rejected: a runtime flag, which would leave the bug
paths in the production binary.
