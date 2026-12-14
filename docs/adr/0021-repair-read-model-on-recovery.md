# 0021 The read model is repaired from actor storage when an actor recovers

Status: accepted; implemented in the server (`internal/api` `Reconciler`,
`runtime.Deps.Recovery`, pgrepo migration 003).

Context: the API's read model (balances, ledger entries, switch
transitions, and payment outcomes) is written by the `Projector` from
runtime observations, asynchronously and in batches, so that one database
write covers many observations. Two kinds of observations never reach it:

- those still queued in the `Projector` when the process stops;
- those of a commit whose outcome was unknown: `Update` failed, the commit
  became durable anyway, and the runtime rebuilt the actor without
  publishing the commit's events (ADR 0013).

For those payments the read model could miss postings, transitions, or the
outcome, permanently. The actors' storage is the record of truth.

Decision: repair the read model from the actors' storage whenever an actor
recovers, before it handles any input.

- The runtime takes an optional `RecoveryHook`. After an actor's `Recover`
  has committed, on the actor's goroutine, the runtime calls
  `Recovered(ctx, node, store, actor)`. The actor handles no input until
  the hook returns, so its storage does not change during the hook. An
  error fails the recovery, which is retried with backoff like a failed
  `Recover`. Every start recovers every actor, and so does every rebuild
  after a failed commit, which is exactly when observations can be
  missing.
- `api.Reconciler` is that hook. It first waits for the `Projector` to
  apply everything observed before the recovery (`Sync`), then:
  - For a bank, it reads the journal and turns every record after the
    bank's journal mark into the change the `Projector` would have made
    for its posting (the same function). Changes for accounts the read
    model does not know (sandboxes that expired) are dropped. The changes
    are applied in batches of `DefaultProjectorBatch`; the last write also
    moves the bank's mark to the last record. Records up to the mark are
    only read, to learn the payer of each reserve, to which a later commit
    is attributed.
  - For the switch, it reads every stored payment that has no outcome,
    with the state of its last transition, and for each one whose state
    in the switch differs, appends a transition to the switch's state with
    cause `recover` and, if that state is terminal, the outcome.
- A delta is applied at most once per (account, transaction, step). A bank
  posts to a customer account at most once per transaction and step, so
  this identifies the posting; a replayed posting that the `Projector`
  already applied changes nothing. pgrepo enforces it with a unique index
  and a `NOT EXISTS` in the same statement that applies the delta; memrepo
  keeps a set per account.

Why it is sound under the storage contract (ADR 0004, ADR 0015):

- The journal is append-only and `Journal` visits it in order. A record is
  in the journal if and only if its batch is durable, whatever `Update`
  returned. The runtime fences the store before `Recover`, so once the hook
  runs no write of an earlier incarnation can still land.
- The mark is written in the same `Apply` (all or none) as the last batch
  of the replay, after every earlier batch succeeded. So every record up to
  the mark is in the read model, either observed or replayed; a replay that
  fails leaves the mark where it was, and the next recovery replays the
  same records again, which the per-posting rule makes harmless.
- A payment's outcome and its terminal transition are written in one
  `Apply`, so a payment with an outcome already has its terminal state, and
  a terminal state never changes (I5). Only payments without an outcome
  need comparing.
- Waiting for `Sync` first means the replay never races the `Projector` on
  the recovering actor's records: the actor produced nothing since, and
  everything it produced before is applied. Postings of other banks touch
  other accounts.

What "matches the journal" means after a repair: each account's balance
and its set of entries (transaction, step, amount) equal what the journal's
postings give, and each payment's status and last transition equal the
switch's state. Replayed entries and transitions carry the time of the
recovery, not of the commit, which the storage does not record, and a
replayed entry's `balance_after` is the running balance when it was
applied. The switch stores only each payment's current state, so a trail
that lost intermediate transitions ends in the right state without them.

Cost: nothing per payment. The hook writes only on recovery, and the extra
`NOT EXISTS` and unique index are on the statement the `Projector` already
sends, so no statement is added per payment. Database round trips per
payment, counted as `scripts/bench.sh` counts them but in a short run
(`scripts/with-postgres.sh switchyard-load -duration 1s -warmup 0 -runs 1
-concurrency 1 -identities 4 -storm-clients 1 -storm-payments 1
-storm-attempts 1 -round-trips 200`), three runs each on one shared machine:
12.5, 13.5, 13.4 before and 12.6, 13.0, 13.1 after; the spread comes from
how many observations each read-model write happens to cover. Each bank recovery reads the bank's whole
journal, because `core.Storage` has no way to start a journal walk at a
sequence number; pgstore reads it in pages of 512 records. Starting the
server costs one more journal read per bank and one query of the payments
without an outcome; the first start after this change replays every
journal record once.

Rejected:

- Writing the read model in the same transaction as the journal batch. The
  read model would be exactly as durable as the journal, but pgstore owns
  the actors' transaction and its statements, the memory stores have no
  shared transaction, and every actor commit would carry the read-model
  statements, undoing the batching that lets one write cover many
  observations.
- Rebuilding the read model from scratch on every start. It needs no
  marks, but costs a write per journal record on every start, and the API
  could not answer reads until it finished.
- Repairing only at process start. A commit whose outcome is unknown
  rebuilds the actor without a restart, and its postings would stay
  missing until the next deploy.
