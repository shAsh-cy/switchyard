# Trace format

A trace is the complete record of one simulator run in `record` mode. The Go
encoder is in `internal/trace`; the TypeScript decoder is in `web/src/engine`.
Both are tested against the same golden files in `testdata/trace/`. Event
kinds, state names, and other constants are generated for TypeScript by
`tools/gents` from `internal/core`, never copied by hand.

Everything is little-endian. Version 1.

## File layout

```text
header   64 bytes
record   64 bytes   seq 1
record   64 bytes   seq 2
...
record   64 bytes   seq N   (kind = End)
```

The number of records is `(len - 64) / 64`. A file whose length is not
`64 + 64*k` is invalid. Sequence numbers are implicit: the record at index
`i` (from 0) has `seq = i + 1`. Seeking to any event is O(1).

## Header

| Offset | Size | Field | Notes |
|---|---|---|---|
| 0 | 4 | magic | ASCII `SWTR` |
| 4 | 2 | version | `1` |
| 6 | 2 | record size | `64` |
| 8 | 8 | seed | `uint64` |
| 16 | 8 | mutation bits | `mutation.Set.Bits()`, bit `n` set means `Mnn` enabled |
| 24 | 8 | profile digest | FNV-1a 64 of the encoded swarm profile |
| 32 | 1 | node count | client, PSP, switch, and banks |
| 33 | 1 | bank count | |
| 34 | 30 | reserved | zero |

## Record

| Offset | Size | Field | Type |
|---|---|---|---|
| 0 | 8 | time | `int64` global virtual nanoseconds |
| 8 | 8 | cause | `uint64` seq of the causal parent, 0 for a root |
| 16 | 8 | txn | `uint64` |
| 24 | 8 | msg id | `uint64` |
| 32 | 8 | amount | `int64` paise |
| 40 | 8 | account | `uint64` |
| 48 | 8 | account2 | `uint64` |
| 56 | 1 | kind | `EventKind` |
| 57 | 1 | node | `NodeID` |
| 58 | 1 | peer | `NodeID` |
| 59 | 1 | msg | `MsgKind` |
| 60 | 1 | state from | `StateCode` |
| 61 | 1 | state to | `StateCode` |
| 62 | 1 | result | `Result`, or kind-specific (below) |
| 63 | 1 | flags | `Flag*` bits |

### Field use per kind

| Kind | node | peer | msg / msg id / txn | amount | account, account2 | state from, to | result | flags |
|---|---|---|---|---|---|---|---|---|
| Transition | actor | | txn | | | from, to | | |
| Posting | bank | | request kind, txn | amount | from account, to account | | | |
| Ignored | actor | sender | message | | | | message result | |
| Ignored (stale deadline) | actor | actor | msg `None`, txn | | | | `TimerKind` | |
| Prune | actor | | txn | | | switch, PSP: to = state held; bank: from = debit state, to = credit state (0 for a side it did not hold) | | |
| Send | sender | receiver | message | amount | payer, payee (client messages: key, fingerprint) | reason, status | message result | |
| Deliver | receiver | sender | same as Send | | | | | duplicate, delayed, reordered |
| Drop | intended receiver | sender | same as Send | | | | | |
| Timer | actor | | txn | | | | `TimerKind` | |
| Crash | node | | | | | | | torn, mid-step |
| Restart | node | | | | | | | |
| Partition | from node | to node | | | | | | asymmetric |
| Heal | from node | to node | | | | | | |
| ClockJump | node | | | jump in ns | | | | |
| Phase | | | | | | | `Phase` | |
| Violation | node | | txn | amount | | | `InvariantID` | |
| End | | | | | state hash | | | |

In a run whose profile groups (docs/adr/0018-simulate-group-commit.md), a
message's `Deliver` and a timer's `Timer` event are emitted when the actor
handles them, at the group's commit, not when they arrive; a message that
waits for a group when its node crashes gets a `Drop`. The events of a step
(transitions, postings, sends) keep the step's `Deliver` or `Timer` event as
their cause, but follow every `Deliver` and `Timer` of the group, because
they are released only after the group's single commit.

A `Prune` record says that the actor deleted its settled record of the
transaction after the retention window
(docs/adr/0023-prune-settled-records.md). It is staged in the pruning batch,
like a transition, so it appears only if the deletion is durable. The
`Timer` event that causes it has txn 0 and `TimerKind` `Prune`. Prune
records appear only in runs whose profile prunes (the `retention` profile,
and swarm profiles that lose no messages, have no partitions, and whose
clocks do not jump); the profile digest covers that choice.

## State hash

The final state hash is FNV-1a 64 over every node's storage, in NodeID order.
For each node: the node id byte, then for every key from `Storage.Load` in key
order the 9-byte key encoding (`core.Key.AppendKey`), the value length as a
little-endian `uint32`, and the value bytes, then for every journal record the
record length as a little-endian `uint32` and the record bytes. Because the hash
covers storage contents rather than in-memory structures, it is identical for
every conforming `Storage` backend.

The trace hash is SHA-256 of the complete trace file. The determinism test
requires both hashes to be identical across runs, natively and in WebAssembly.

## Message encoding

`core.Message.AppendBinary` produces 104 bytes: a 72-byte body followed by a
32-byte tag. The tag is an HMAC-SHA-256 over the body for the link
`From -> To`, or zero when authentication is off.

| Offset | Size | Field |
|---|---|---|
| 0 | 1 | wire version, `1` |
| 1 | 1 | kind |
| 2 | 1 | from |
| 3 | 1 | to |
| 4 | 1 | result |
| 5 | 1 | reason |
| 6 | 1 | status |
| 7 | 1 | zero |
| 8 | 8 | msg id |
| 16 | 8 | txn |
| 24 | 8 | amount |
| 32 | 8 | payer |
| 40 | 8 | payee |
| 48 | 8 | idempotency key |
| 56 | 8 | fingerprint |
| 64 | 8 | tenant |
| 72 | 32 | tag |

## Worked example

A `Posting` record: bank1 (node 3) reserves 500.00 INR (50000 paise) for txn
7 at virtual time 1.5 ms, caused by event 41, moving money from customer
account 16 of bank1 to its holds account.

- account = `NewAccountID(3, 16)` = `0x0300000000000010`
- account2 = `NewAccountID(3, 2)` = `0x0300000000000002`
- msg = `DebitReserve` = 20 = `0x14`

```text
offset  bytes
00      60 e3 16 00 00 00 00 00   time     1500000
08      29 00 00 00 00 00 00 00   cause    41
16      07 00 00 00 00 00 00 00   txn      7
24      00 00 00 00 00 00 00 00   msg id   0
32      50 c3 00 00 00 00 00 00   amount   50000
40      10 00 00 00 00 00 00 03   account  bank1/16
48      02 00 00 00 00 00 00 03   account2 bank1/holds
56      02 03 00 14 00 00 00 00   kind=Posting node=3 peer=0 msg=20 from=0 to=0 result=0 flags=0
```

`testdata/trace/posting.bin` holds exactly this record after a header with
seed 1, no mutations, profile digest 0, 5 nodes, and 2 banks. Both test suites
decode it and assert every field.
