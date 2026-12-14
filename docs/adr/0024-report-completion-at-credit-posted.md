# 0024 Report completion at CREDIT_POSTED

Status: accepted; implemented in `internal/core` (switch), `internal/invariant`
(I5), `internal/runtime` (trail and stage timings), and `internal/api`
(projector and read model repair).

Context: the switch reported `COMPLETED` only in its terminal state. On the
happy path the client heard `COMPLETED` from the PSP after nine sequential
durable commits:

| # | Commit | Node |
|---|---|---|
| 1 | `PSP_SUBMITTED` | PSP |
| 2 | `INITIATED` | switch |
| 3 | debit reserved | payer bank |
| 4 | `DEBIT_RESERVED` | switch |
| 5 | credit applied | payee bank |
| 6 | `CREDIT_POSTED` | switch |
| 7 | debit committed | payer bank |
| 8 | `COMPLETED` | switch |
| 9 | `PSP_COMPLETED` | PSP |

`CREDIT_POSTED` has one exit, `COMPLETED` on `COMMITTED` (docs/PROTOCOL.md
section 4). The credit is applied, and the payer bank holds the debit as a
reservation that only `DebitVoid` releases, which the switch sends only
from `REVERSAL_PENDING`, a state `CREDIT_POSTED` never reaches; the bank
cannot refuse the commit of a reserved debit. So the outcome is decided at
commit 6; commits 7 and 8 are cleanup that moves the held money to the
settlement account.

Decision: `SwitchState.Status()` reports `COMPLETED` for `CREDIT_POSTED`.
The switch answers `Pay` and `Status` with it and sends the terminal
notification (ADR 0016) after the `CREDIT_POSTED` commit instead of after
the `COMPLETED` commit, once per payment: the move to `COMPLETED` reports
the same status and notifies nothing. The PSP is unchanged. The happy path
the client waits for becomes commits 1 to 6 and then `PSP_COMPLETED`; the
debit's commit and `COMPLETED` run alongside the reply.

Every consumer outside the protocol actors takes the outcome from the same
transition, so that no reader ever sees a terminal status that later
differs:

- `runtime.Trail.Settled`, which `POST /v1/payments` waits for, returns
  the status of the switch's first transition whose `Status()` is terminal.
  `Trail.Finished` reports the switch's terminal state, for tests and tools
  that need the debit's commit to have happened.
- The API projector writes the outcome at that transition (and writes the
  same outcome again at `COMPLETED`).
- The read model repair (ADR 0021) writes the outcome from any state whose
  `Status()` is terminal, and `UnsettledPayments` also returns a payment
  that has its outcome but whose last transition is not a terminal state,
  so that a lost `COMPLETED` transition is replayed on recovery.
- Stage timings (`runtime.Timings`) stop counting the bank's and the
  switch's commits after the deciding one, which run alongside the response,
  and keep counting the PSP's, which the response waits for. The commit
  floor of `switchyard-load` therefore counts the commits on the new path.

What a reader sees changes in one way: the `POST` answer of a completed
payment lists transitions up to `CREDIT_POSTED`, and a later `GET` may add
`COMPLETED`; the payer's `commit` ledger entry, which moves its held amount
to zero, may also follow the answer. Balances available to spend are final
at the answer: the payer's was reduced at the reservation and the payee's
increased by the credit. Status never changes.

Invariants:

- I5 Stable outcomes, restated over the decided status: the switch's
  status is decided once `Status()` is terminal (a terminal state, or
  `CREDIT_POSTED`). A transition out of a terminal state, or one that
  changes a decided status, is a violation; a terminal status the PSP
  reports must equal the switch's decided status at that moment, in the
  incremental check and in the audit.
- I8 Terminality, unchanged: a payment is settled only when the switch is in
  a terminal state and the PSP agrees, so a run does not drain while a
  switch sits in `CREDIT_POSTED`.
- I9 Outcome agreement, unchanged: it is checked at quiescence, where the
  switch has reached `COMPLETED`. For a client, `COMPLETED` now means the
  credit is applied and the debit is reserved and will be committed.

Retention (ADR 0023) is unchanged: the switch prunes only terminal
records, and a record at `CREDIT_POSTED` keeps its outbox entry
(`DebitCommit`) and its retry timer, so it is not pruned until it reaches
`COMPLETED` (`TestSwitchKeepsDecidedRecordUntilTerminal`). The PSP's record
becomes terminal, and so eligible for pruning, earlier than before, but
the PSP needs nothing more from the switch once it is terminal.

Mutation M19 reports `COMPLETED` from `CREDIT_UNCERTAIN`, one state too
early (a `CANCELLED` reply can still reverse the payment). The restated I5
catches it the moment the PSP replies to its client.

Latency: two durable commits and two messages (`DebitCommit` and
`CommitReply`) leave the path of the reply. At the 2.9 ms median durable
commit of docs/STATUS.md that is about 6 ms of the 30 ms p50 at
concurrency 1.

Evidence:

| Check | Result |
|---|---|
| `switchyard-sim search --count 3000 --start 1 --profile swarm` | no violation |
| `switchyard-sim search --count 500 --start 1 --profile retention` | no violation |
| `make mutation-table` (docs/MUTATIONS.md) | M19 detected in 20 of 20 searches, by I5 each time; M02 to M18 detected in 20 of 20 each, as before; M01 in 0 of 20, as before (ADR 0017) |
| API tests on memrepo and pgrepo: concurrent `POST`, replay, and `GET` of 16 payments report one status (`TestStatusNeverChanges`); the restart and unknown-outcome repair tests lose the `COMPLETED` transition after the outcome was taken from `CREDIT_POSTED` and still match the journal | pass |

Measured effect. Short `switchyard-load` runs
(`scripts/with-postgres.sh switchyard-load -concurrency 1,16 -runs 3
-duration 5s -round-trips 100 -storm-clients 4 -storm-payments 5`),
alternating the server built from the commit before this change
(`e34d7bf`) and after it, two runs each, on the machine of docs/STATUS.md
while it ran unrelated jobs. The median durable commit took 16 to 20 ms
instead of about 3 ms, so the latencies are dominated by that load and
are not comparable with docs/STATUS.md; the full benchmark is to be run on
a quiet machine.

| | before, run 1 | before, run 2 | after, run 1 | after, run 2 |
|---|---|---|---|---|
| Load average (1 min) at the start | 41.2 | 52.6 | 55.6 | 48.9 |
| Actor commits on the path of the response, median | 9 | 9 | 7 | 7 |
| Commit floor, with the API's commit | 10 | 10 | 8 | 8 |
| Median durable actor commit | 16.1 ms | 15.6 ms | 19.8 ms | 16.0 ms |
| Database round trips per payment | 13.8 | 13.4 | 13.9 | 13.6 |
| Switch terminal (before) or deciding (after) commit to response, p50, concurrency 1 | 21.7 ms | 23.2 ms | 31.0 ms | 24.6 ms |
| p50, concurrency 1 | 180.0 ms | 225.4 ms | 219.0 ms | 164.2 ms |
| p50, concurrency 16 | 555.5 ms | 616.4 ms | 418.7 ms | 351.8 ms |

The commits a payment waits for fall from nine to seven, as expected. The
database round trips per payment do not change: the same commits happen,
two of them after the response. The time from the switch's commit to the
response includes, before and after, the PSP's commit of the status, which
the response waits for; at these commit times it is one commit plus
scheduling delay either way. The latencies moved by more between runs of
the same binary than the two removed commits are worth, so this run shows
the commit count, not the latency gain.

Rejected:

- Reporting `COMPLETED` at `CREDIT_UNCERTAIN` or earlier: the credit may
  be cancelled there (M19).
- Committing the debit before crediting, so that the credit is the last
  step: a credit can be declined, which would need a refund path that the
  protocol does not have.
- Answering the `POST` at `CREDIT_POSTED` while the read model still took
  the outcome from `COMPLETED`: a replay or `GET` could answer `PENDING`
  after the `POST` answered `COMPLETED`, which the first evaluation of this
  decision observed and which `TestStatusNeverChanges` now catches.
