# 0017 Keep the bank inbox; M01 is an equivalent mutation

Status: accepted

Context: mutation M01 removes the bank's inbox replay, so a duplicated
request is decided again by the per-transaction state table. No search has
detected it (docs/MUTATIONS.md). docs/PROTOCOL.md claimed that the inbox
guarantees a byte-identical reply to a duplicate, but no invariant checked
reply stability, so the claim was not evidence. I11 (reply stability: a bank
never answers the same `(sender, msg_id)` two different ways) now checks it
in every run.

Measurements, with I11 in the monitor:

- `switchyard-sim search --mutations M01 --duration 100s --workers 6`
  (swarm): 15,276 seeds, no violation. Profiles crashy, lossy, and timeouts,
  20 s each: 3,452, 5,652, and 4,233 seeds, no violation.
- `TestM01RepliesEqualInboxReplies` (`internal/core/bank`, `-tags
  mutation`): for every sequence of up to four switch requests of one
  transaction, with payers and payees that succeed or are refused, a bank
  without the replay sends exactly the messages and postings of a bank with
  it.
- The detector works: with one state-table cell changed to answer a repeated
  declined `DebitReserve` with reason `NONE` instead of the recorded reason,
  the unit test fails, and `switchyard-sim search --mutations M01` reports
  I11 at seed 1 (event 246).

So M01 is an equivalent mutation: the state table records the result,
reason, and amount it decided and answers every repeat with them, which is
what the inbox replays.

Decision: keep the inbox, and keep M01 in the table as the documented
equivalent mutation, the declared exception to `--min-detected`.

What the inbox buys, precisely: reply stability for exact duplicates by
construction, independent of every state-table cell. Without it, reply
stability rests on each repeat cell reproducing the original reply, which
I11 checks but only for the paths the simulator reaches. It does not buy
safety: double application is refused by the state table alone (M01 shows
it), and I2 holds without it.

What it costs: one stored reply per applied request (`core.EncodedSize`
bytes), written in the same batch as the state change, never pruned, and
reloaded on every start (docs/STATUS.md, actor state retention).

Rejected:

- Removing the inbox and retiring M01. It would save the stored replies,
  but retiring a mutation ID needs `tools/mutdiff` and the mutation table
  to accept an ID without a hook, and the inbox's guarantee would then rest
  on the state table alone. Reconsider together with pruning actor state.
- Writing a mutation that makes the replay itself wrong so that "the inbox
  is tested". It would test the replay code, not whether the inbox is
  needed.

## Retention, checked

With retention (ADR 0023) a bank deletes settled records, so one more case
could make the inbox necessary: a bank that has pruned a payment's record
while its inbox still holds the request, and a late duplicate that
arrives then. The state table would take the duplicate as new; only the
inbox would refuse it. Tried:

- The code. `stagePrune` deletes the transaction record and the inbox
  records of all five request steps in one `Storage.Update`, and `forget`
  drops both from memory after it commits. The switch gives every request,
  retries included, the ID `MsgIDFor(txn, step)` that the prune deletes.
  No state has the record gone and the inbox entry kept.
- `TestM01EquivalentAfterPrune` (`internal/core/bank`, `-tags mutation`):
  for six request sequences that settle a bank, after the prune, a late
  duplicate of each of the five request kinds gets the same replies and
  postings with and without M01, and storage holds neither record nor
  inbox entry. With the prune changed to keep the inbox, the test fails.
- `switchyard-sim search --mutations M01 --profile retention --duration
  120s`: 10,150 seeds, no violation. The retention profile never delivers
  a message after the window, by its assumption, so this checks only that
  pruning does not change M01's equivalence inside it.

Result: no case where only the inbox stops a duplicate. M01 stays an
equivalent mutation, and the inbox stays as defence in depth. A message
that arrives after the window is outside the assumption and is not
stopped by either, as ADR 0023 says.
