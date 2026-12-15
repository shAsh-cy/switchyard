# 0023 Prune settled records after a retention window

Status: accepted; implemented in `internal/core` (bank, switch, PSP), the
storage contract, the simulator, and the server (`SWITCHYARD_RETENTION`).

Context: every actor kept the record of every transaction for ever. The
bank's transaction record and inbox, the switch's transaction record, and
the PSP's idempotency record grow with every payment, and each actor loads
all of them into memory at recovery. A record that can no longer change is
kept only to answer late messages: a retried request gets its cached reply
from the bank inbox, a late `Pay` or `Status` finds the switch's terminal
state, and a repeated `Idempotency-Key` finds the PSP's result. Those
records are tombstones: they refuse to apply a late message a second time.
Deleting one makes the actor forget that it ever saw the payment, so a late
message about it would be taken as new.

Decision: with `core.Config.Retention` set to a window `W > 0`, each actor
deletes a settled record once no message about it has arrived for `W`.

- Settled. Bank: a transaction record whose debit side is not
  `DEBIT_RESERVED` (a reservation still holds money, and the switch will
  commit or void it). Switch: a terminal transaction (it has no outbox
  entry). PSP: a terminal record. These are the states whose ledger effect
  and outcome can no longer change.
- Idle. An actor notes the time of the last message about each settled
  record on its own clock (`core.Retention`): every switch request for the
  bank, every message with the TxnID for the switch, every `ClientPay` or
  `ClientStatus` with the key and every `StatusReply` for the PSP. The
  times live in memory only; `Recover` settles every loaded record at the
  time of the recovery, which can only delay pruning.
- Sweep. The actor arms one `TimerPrune` timer (TxnID 0) while it holds
  settled records, at most once per `W/4`. When it fires, the actor deletes
  every expired record in one `Storage.Update`: the bank deletes the
  transaction record and its inbox records (`MsgIDFor(txn, step)` for the
  request steps), the switch its transaction record, the PSP its
  idempotency record. The batch stages one `Prune` event per record
  (ADR 0013), so a trace shows a prune exactly when it is durable. Only
  after the commit does the actor forget the records in memory, and then
  it calls `Storage.Prune`.
- Never pruned: accounts, balances, and the bank's ledger journal. The
  journal's hash chain and `switchyard-server audit` are unchanged; a
  pruned transaction's postings stay in the journal.
- `Storage.Prune` gives back the space of deleted and overwritten keys and
  changes nothing that `Load` or `Journal` visit. The simulator's
  write-ahead log rewrites itself as one record of the live keys and the
  journal once it has grown to twice that compacted size (it replays every
  record at start, so without this a deleted key still costs replay time;
  waiting for twice the size keeps a sweep that deletes a few records from
  copying every live byte); memstore rebuilds its maps; PostgreSQL deletes
  the row in the deleting transaction and autovacuum reuses the space, so
  pgstore does nothing and no migration is needed. Group commit forwards a
  step's `Prune` after the group's write succeeds. The conformance suite
  (`internal/storagetest`) checks that a prune keeps the state and the
  journal across a reopen.

The assumption. Pruning is safe only if no message about a payment reaches
an actor more than `W` after the previous message about it, once the
payment is settled there. Nothing checks this at run time; the window has
to be chosen to make it true. It requires:

1. `W` exceeds the longest silence of a sender that still has something to
   say about the payment: the switch's retry cap (`RetryCap`), the PSP's
   poll cap (`PollCap`), and the client's retry interval, each plus the
   longest time the sender can be down and restarting.
2. `W` exceeds the longest time a message can spend in flight, including
   a duplicate copy, a reordering hold, and a queue wait in a group.
3. The actor's clock does not jump. Production uses `runtime.SteadyTime`,
   which is monotonic; a clock stepped forward would prune early.
4. A client never reuses an `Idempotency-Key` more than `W` after the last
   request with it. After the window the PSP answers `UNKNOWN` for the key
   and a `ClientPay` with it starts a new payment. The window is therefore
   also the shortest time for which a key is honoured.

A message that breaks the assumption is not refused; it is applied as new.
The invariants catch the result: a bank that reserves a pruned debit again
posts it twice (I2, I3, I7), a switch that starts a pruned transaction again
moves it out of a terminal state (I5), and a PSP that starts a new payment
for a known key answers it with a second TxnID (I6).

In the simulator. Lost messages and partitions leave a sender retrying into
silence for as long as they last, and the clocks family jumps clocks, so no
finite window bounds message lifetime under them. A profile prunes only when
it loses no messages, has no partitions, and its clocks do not jump: the
`retention` profile (delays, duplicates, reordering, crashes, storage
faults) and every swarm seed whose draw leaves those three off (about one
in eight). The window is derived from the profile:

    W = 2 * (max(client retry, max(RetryCap, PollCap) + DowntimeMax) + in flight) + 1 s

plus 1 % for clock drift, where in flight is the longest latency, jitter,
spike, reordering hold, and group wait. Doubling covers two crashes of a
sender in a row and a late copy behind a prompt one. The workload honours
assumption 4: with pruning on, its duplicate and key-reuse requests reuse
only keys issued within the client retry interval. A prune timer counts as
pending work, so a pruning run drains only when every settled record has
been pruned and the audits see the end state with nothing left to prune.
The invariant monitor records what each `Prune` event removed and audits a
pruned record as still holding that state, while its node is up and does
not list the transaction again (`snapshot.fillPruned`); a record that comes
back is audited as listed. I10 (cross-tenant payments) is also checked on
each client reply in pruning runs, because the PSP may forget the payment
before the final audit reads its records.

Mutation M18 prunes after a tenth of the window. The mutation table reports
which invariant catches it.

In the server. `SWITCHYARD_RETENTION` (a Go duration of at least one hour)
sets the window; the default, 0, keeps every record. A deployment that sets
it must also make sure that its clients do not retry a payment, or reuse its
`Idempotency-Key`, after the window.

Consequences:

- Memory and storage of the actors are bounded by the payments of the last
  window instead of all payments ever made.
- Profiles that prune have a new digest (the encoding version gains 2 and a
  trailing field); other profiles keep theirs. Swarm seeds that prune have
  different traces than before, because they prune and their workload
  reuses keys only within the horizon.
- A trace has a new event kind, `Prune` (4), and a new timer kind, `Prune`
  (6). The web app must map both.

Rejected:

- Pruning a fixed time after the record settled, rather than after the last
  message. A switch still retrying a commit whose replies are lost would
  then reach a bank that has already forgotten the commit; measuring from
  the last message makes the window a bound on silence, which the retry
  and poll caps bound directly.
- Pruning from the runtime with a periodic scan over storage. The runtime
  cannot know which records are settled without decoding them, and the
  simulator would not run the rule; an actor-driven timer is the same code
  in both.
- Keeping a compact tombstone (TxnID only) instead of deleting. It bounds
  the size of each record but not their number, which grows without limit.
