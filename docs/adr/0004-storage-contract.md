# 0004 Storage is a batched key-value store plus a journal

Status: accepted

Context: the same actors must run on a simulated write-ahead log and on
PostgreSQL, and both must produce the same state hash.

Decision: `core.Storage` has three methods. `Update(*Batch)` applies a batch
of `Put`, `Delete`, and `Append` operations atomically and durably. `Load`
visits all keys in order, and `Journal` visits appended records in order.
Keys are `(Space, uint64)`. Values are opaque bytes encoded by the actor that
owns them.

Actors keep their whole working state in memory, rebuilt from `Load` in
`Recover`. Storage is written, never read, on the hot path. This is the
single-writer model the server relies on for "no read round trips".

Rejected:

- A closure-based `Update(func(Tx) error)`. Closures allocate on the hot path
  and make it easy to read inside a transaction, which the single-writer model
  does not need.
- A relational schema per actor in the core contract. It would leak storage
  layout into the protocol and make the simulator's store far larger. The
  PostgreSQL backend may still project data into relational tables for the
  API, as long as `Load` returns exactly what was written.
