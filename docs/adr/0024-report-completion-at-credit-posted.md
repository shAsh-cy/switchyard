# 0024 Report completion at CREDIT_POSTED: evaluated, not adopted yet

Status: proposed, not adopted. The core change is ready (see Evidence);
it waits for the read model to take the outcome from the same state.

Context: the switch reports `COMPLETED` only in its terminal state. On the
happy path the client hears `COMPLETED` from the PSP after nine sequential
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
from `REVERSAL_PENDING`, a state `CREDIT_POSTED` never reaches. So the
outcome is decided at commit 6; commits 7 and 8 are cleanup that moves the
held money to the settlement account.

Proposal: `SwitchState.Status()` reports `COMPLETED` for `CREDIT_POSTED`;
the switch answers `Pay` and `Status` with it and sends the terminal
notification (ADR 0016) after the `CREDIT_POSTED` commit instead of after
the `COMPLETED` commit (once per payment: the move to `COMPLETED` reports
the same status and notifies nothing). The PSP is unchanged.

Latency. The PSP would hold `COMPLETED` after commit 7 of a new sequence
(1 to 6, then `PSP_COMPLETED`), two commits and two messages (`DebitCommit`
and `CommitReply`) sooner. At the 2.9 ms median durable commit of
docs/STATUS.md that is about 6 ms of the 30 ms p50 at concurrency 1. The
HTTP API answers `POST /v1/payments` at the switch's terminal commit
(`runtime.Trail.Settled`), commit 8 today; with the trail and the read
model reading the decided status it would answer at commit 6, the same two
commits sooner.

Invariants, restated (implemented and tested on the evaluation branch):

- I5 Stable outcomes. "Terminal" becomes "decided": the switch's status is
  decided once `Status()` is terminal (a terminal state, or
  `CREDIT_POSTED`). A transition out of a terminal state, or one that
  changes a decided status, is a violation; a terminal status the PSP
  reports must equal the switch's decided status at that moment, in the
  incremental check and in the audit.
- I8 Terminality. Unchanged: a payment is settled only when the switch is
  in a terminal state and the PSP agrees, so a run does not drain while a
  switch sits in `CREDIT_POSTED`.
- I9 Outcome agreement. Unchanged, because it is checked at quiescence,
  where the switch has reached `COMPLETED`. Its meaning for a client
  changes: `COMPLETED` then means the credit is applied and the debit is
  reserved and will be committed, not that the debit is already committed.

Mutation M19 reports `COMPLETED` from `CREDIT_UNCERTAIN`, one state too
early (the credit may still be cancelled). The restated I5 catches it the
moment the PSP replies to its client.

Why not adopted now: the switch's terminal state is the outcome for two
consumers outside the protocol actors, and the change cannot land without
them.

1. The API's read model takes a payment's outcome from the switch's
   terminal transition (`internal/api/projector.go`, `appendTransition`).
   With the proposal alone, the PSP holds `COMPLETED` while the read model
   still says `PENDING` for one bank commit and one switch commit. A first
   `POST` could answer `COMPLETED` (the trail wakes on the PSP's terminal
   state) and a replay of it, or a `GET`, answer `PENDING`: a terminal
   status that appears to change, which the API promises never happens
   (docs/PROTOCOL.md section 6).
2. `runtime.Trail.Settled` and the test deployment's `Settle` treat the
   switch's terminal state as the end of a payment. With the proposal,
   `Settle` returned before the `COMPLETED` transition in 2 of 30 runs of
   the runtime's sandbox tests.

To adopt: the projector records the outcome at the first switch transition
whose `Status()` is terminal, `Trail.Settled` does the same, and the test
deployment's `Settle` waits for the switch's terminal state; then the core
change applies as evaluated. docs/PROTOCOL.md sections 3, 4, and 10 and
INVARIANTS.md I5 and I9 change as described above.

Evidence (evaluation branch `worktree-agent-a8d25316c510526ff-early-completion`,
one commit on top of the retention work): the switch, PSP, and invariant
unit tests pass with the new state table and notification rule; seeds 1
to 3000 of the swarm profile and 1 to 500 of the retention profile pass
every invariant; M16 (notification before the deciding commit) is still
caught by I5 (swarm seed 2); M19 is caught by I5 (swarm seed 2). The full
mutation table was not run on it, since it is not adopted.

Rejected:

- Reporting `COMPLETED` at `CREDIT_UNCERTAIN` or earlier: the credit may
  be cancelled there (M19).
- Committing the debit before crediting, so that the credit is the last
  step: a credit can be declined, which would need a refund path that the
  protocol does not have.
