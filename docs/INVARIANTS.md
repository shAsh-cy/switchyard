# Invariants

The simulator checks these invariants. I1 to I6 are checked after every event
by O(1) incremental checkers that consume observed events (`core.Event`), and
re-verified by full-scan auditors that read the live actors' views
(`core.BankView`, `core.SwitchView`, `core.PSPView`) every N events and at the
end of the run. The auditors exist to validate the incremental checkers: if
they disagree, that is itself reported as a violation of the invariant
concerned. I11 is also checked after every event, without an auditor.

I7 to I9 are checked at quiescence: after the heal phase, once every payment
is terminal and the run has drained (no message to a protocol node, no timer,
no client retry, and no restart is still queued), or once the liveness bound
has elapsed. Draining first matters: a duplicated, delayed, or reordered
message still in flight when the payments settle can still post, and the
audit must see its effect.

`internal/invariant` implements I1 to I9 and I11. Each has a unit test that feeds a
hand-built event sequence that violates it. I10 needs to know what the
client asked for (which tenant a payment names, and the terms of each
opening), which no event carries, so the simulated client in `internal/sim`
checks it; mutations M14 and M15 show it firing.

## Inputs the checkers rely on

| Event | Gives |
|---|---|
| `EvPosting` | bank, txn, from account, to account, amount, step (`Msg` = the request kind that caused it) |
| `EvTransition` | node, txn, from state, to state |
| `EvPrune` | node, txn, and the state of the record it deleted |
| `EvSend` / `EvDeliver` of `ClientPay` | idempotency key, fingerprint |
| `EvSend` of `ClientReply` | key, txn, status reported to the client |

## Pruned records

In a run whose profile prunes (ADR 0023), actors delete settled records
once no message about them has arrived for the retention window, so a view
no longer lists them. The monitor records the state each `EvPrune` removed,
and the auditors read a pruned switch or bank record as still holding that
state, as long as its node is up and its view does not list the
transaction again. Every invariant therefore keeps its meaning: pruning
deletes no fact the invariants are about, only an actor's copy of it. A
pruned record that an actor re-creates (because a late message broke the
retention assumption) is audited as listed, and the incremental checks
report the re-creation itself: a second hold or credit posting (I2), a
switch transition out of a terminal state (I5), or a second TxnID for a key
(I6). I10's end-of-run check reads the PSP's records, which a pruning PSP
may have deleted, so in pruning runs the client also checks every
`ClientReply` as it arrives.

## I1 Double entry

Every posting balances, each bank's trial balance is zero, and customer money
plus holds plus settlement payables minus settlement receivables equals the
initial total.

Incremental check: maintain a mirror balance per account from `EvPosting`.
Every posting moves one amount between two accounts of the same bank, so a
posting whose two accounts are in different banks, or whose amount is not
positive, is a violation. The trial balance (sum of all balances including
funding) of each bank stays zero. The initial total is the sum of the first
opening posting of every account (a genesis posting or an `OpenAccount`
posting, out of a funding account and outside any transaction). Any other
posting out of a funding account, any posting into one, and a second opening
of an account would change the balances outside the funding accounts without
changing the initial total, so each is a violation; the identity above then
holds after every posting.

Audit: sum `BankView.Balances` per bank; it must be zero, and the mirror must
equal the view for every account. With every bank up, the balances of every
account but the funding accounts must sum to the initial total.

Why the protocol satisfies it: the ledger only exposes a two-sided posting
operation, and every posting and its balance updates are written in one
atomic `Storage.Update`. A crash cannot persist half a posting, and recovery
discards a torn final write-ahead-log record.

## I2 No double apply

Reserve, commit, void, and credit each take effect at most once per
transaction.

Incremental check: count `EvPosting` per (txn, step). A second posting for the
same (txn, step) is a violation.

Why: the bank's inbox replays recorded replies for duplicate `msg_id`s, and the
per-transaction state table refuses a second reserve, commit, void, or credit
even for a request it has not seen before.

## I3 Atomicity

No transaction is ever both credited and voided, and a debit is committed
only if its credit was applied.

Incremental check: per txn, track credit applied, void applied, and commit
applied. Violation when a txn has both a credit and a void posting, or when a
commit posting precedes its credit posting.

Why: the switch sends `DebitCommit` only from `CREDIT_POSTED`, which it enters
only on a `CREDITED` or `ALREADY_CREDITED` result. It sends `DebitVoid` only
from `REVERSAL_PENDING`, which it enters only when the credit is known not to
have happened (`DECLINED` or `CANCELLED`) or was never sent (reserve
deadline). Tombstones make "known not to have happened" permanent: once a
bank answers `CANCELLED`, a late `Credit` is refused.

## I4 No overdraft

No customer available balance and no holds balance goes negative.

Incremental check: after every posting, the mirror balance of a customer or
holds account is non-negative.

Why: the bank reserves only when the available balance covers the amount, and
commit and void move exactly the reserved amount out of holds, once.

## I5 Stable outcomes

A decided status never changes, and a terminal status reported by the PSP
always equals the switch's decided status.

The switch's status of a transaction is decided once the status it reports
for its state (`core.SwitchState.Status`, docs/PROTOCOL.md section 4) is
terminal: in a terminal state, and in `CREDIT_POSTED`, which reports
`COMPLETED` (ADR 0024).

Incremental check: an `EvTransition` of the switch out of a terminal state,
or from a decided state to a state that reports another status (for
example `CREDIT_POSTED` to `REVERSAL_PENDING`), is a violation. A
`ClientReply` with a terminal status for a txn whose switch status is not
decided at that moment, or that differs from the decided status, is a
violation. Audit: a PSP record in a terminal state whose switch record is
not decided, or is decided with another status, is a violation.

Why: the switch state table has no outgoing transition from a terminal state,
and the only exit of `CREDIT_POSTED` is `COMPLETED`, which reports the same
status. The PSP only reports terminal statuses copied from a `StatusReply`.
The switch puts a terminal status in a `StatusReply`, whether an answer to
`Pay` or `Status` or its unsolicited notification (ADR 0016), only once the
deciding state is durable: answers are built from the state that recovery
reads, and the notification is sent after the commit. So any copy, however
late, duplicated, or reordered, carries the switch's final status, and the
PSP may accept it whether or not it asked. Mutation M16 sends the
notification before the commit, and M19 reports `COMPLETED` from
`CREDIT_UNCERTAIN`, where a `CANCELLED` reply can still reverse the
payment; this check catches both.

## I6 Idempotency

One idempotency key maps to one transaction and one result. Reuse with a
different fingerprint is always rejected.

Incremental check: remember the first fingerprint and txn seen per key. A
`ClientReply` for that key with a different txn, a different terminal status
than an earlier terminal reply, or a non-`REJECTED` status in answer to a
request with a different fingerprint is a violation.

Why: the PSP persists the key, fingerprint, and allocated txn in one commit
before sending `Pay`, and compares fingerprints before answering.

## I7 Conservation (quiescence)

Total customer money equals the initial total, all holds are zero, and total
settlement payables equal total settlement receivables.

Why: at quiescence every transaction is terminal (I8). A `COMPLETED` payment
moved its amount from the payer through holds to payable, and from receivable
to the payee. A `REVERSED` payment returned the hold to the payer. A `FAILED`
payment never held anything.

## I8 Terminality (quiescence)

Every transaction is terminal at the switch, and the PSP agrees. A switch at
`CREDIT_POSTED` has decided `COMPLETED` but is not terminal, so a run does
not drain while one is left: its `DebitCommit` is still outstanding.

Why: every non-terminal switch state has exactly one outstanding request in
the outbox, re-sent with backoff until it is answered or a deadline moves the
state on. Once faults stop, every request is eventually delivered and
answered. Deadlines and retries are re-armed on restart. The PSP polls
`Status` until it holds a terminal status. The switch's terminal
notification usually ends the polling earlier, but the argument does not
rely on it: it is sent once and may be lost.

The liveness bound is a run parameter (`--liveness`, default 120 s of virtual
time after healing). Exceeding it is a violation of I8.

## I9 Outcome agreement (quiescence)

`COMPLETED` means the debit was committed and the credit applied exactly once.
`FAILED` and `REVERSED` mean no net movement.

Audit: for every txn, compare the switch's terminal state with the banks'
debit and credit states and the postings counted by I2.

Why: follows from I2, I3, and the state tables. `COMPLETED` is entered only
from `CREDIT_POSTED` on `COMMITTED`. `REVERSED` only on `VOIDED`, and a void
is only sent when no credit was or will be applied.

It is checked at quiescence, where a completed payment's switch has reached
`COMPLETED`. A client may hear `COMPLETED` earlier, at `CREDIT_POSTED`
(I5): there it means the credit is applied and the debit is reserved and
will be committed, which is the state I9 then finds.

## I10 Tenant isolation

A payment moves money only between accounts of the tenant it names, and a
bank opens an account on one set of terms (tenant and opening balance) only.

The simulated client opens accounts for three tenants (genesis accounts
belong to tenant 0), repeats some openings with the same terms and some with
other terms, pays between accounts of one tenant, and issues payments that
name a tenant owning neither the payer nor the payee.

Check, in the client: an `OpenReply` of `OPENED` for an account that a bank
already answered `OPENED` with other terms is a violation. At the end of the
run, a payment issued across tenants that is `PSP_COMPLETED` is a violation
(in runs whose nodes prune, also a `COMPLETED` reply to such a payment);
I7 and I9 then hold that the `FAILED` or `REVERSED` alternatives moved no
money. That each account is opened at most once is I1 (a second opening
posting).

Why: the bank refuses a `DebitReserve` or `Credit` whose tenant is not the
account's (`UNKNOWN_ACCOUNT`), and answers an `OpenAccount` for an existing
account `OPENED` only when tenant and opening balance match
(docs/PROTOCOL.md section 5).

## I11 Reply stability

A bank never answers the same request, the same `(sender, msg_id)`, two
different ways.

Incremental check: remember the first reply a bank sends for each request:
payment-step replies keyed by transaction and step (their `msg_id` is
`MsgIDFor(txn, step)`; a reply with any other `msg_id` names no request the
switch made and is skipped), `OpenReply` keyed by the client's request id.
A later reply from the same bank to the same request whose kind, result,
reason, or amount differs is a violation. No view holds past replies, so
there is no auditor.

Why: the bank's inbox replays the recorded reply of a request it already
applied, byte for byte. The per-transaction state table also answers every
repeat with the reply it first gave, because it records the result, reason,
and amount it decided (docs/PROTOCOL.md section 5). Either mechanism alone
is enough: mutation M01 removes the inbox replay and I11 does not fire
(ADR 0017). A state-table cell that answered a repeat differently would be
masked by the inbox for exact duplicates and caught by I11 without it.
