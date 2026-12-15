# 0016 The switch notifies the PSP of a terminal status

Status: accepted. Supersedes 0006.

Context: under ADR 0006 the PSP learns an outcome only from the answer to
its next `Status` poll. The first poll fires 50 to 100 ms after `Pay`
(`PollBase` with full jitter and a floor of half the base), so a payment
that settles in a few milliseconds is reported to the client one poll
interval later. Polling sooner raised p99 at high concurrency (docs/STATUS.md).
ADR 0006 rejected a push because it would need an outbox entry and an
acknowledgement, a second outstanding request per transaction, and another
state to fence.

Decision: when a transaction becomes terminal, the switch sends the PSP an
unsolicited `StatusReply` with the terminal status, after the commit that
makes the terminal state durable. Its `msg_id` is `MsgIDFor(txn,
StepNotify)` (step 8), so a trace tells it apart from an answer to `Pay`
(step 1) or `Status` (step 7). The notification is a hint, not a request:

- It has no outbox entry and adds no durable state. It is sent once, never
  re-sent, and not recovered after a restart. Nothing acknowledges it.
- The PSP accepts a terminal `StatusReply` for a transaction it owns in
  `PSP_SUBMITTED` or `PSP_PENDING` whether it asked for one or not. A
  notification with a status that is not terminal is ignored.
- Polling is unchanged and remains the liveness mechanism: if the
  notification is lost, the PSP's next poll finds the outcome.
- A `Pay` that fails at once, from no state, is not notified:
  the reply to that `Pay` already carries `FAILED`. Since ADR 0024 the
  notification is sent at the commit that decides the outcome, which for
  `COMPLETED` is `CREDIT_POSTED`.

Why this avoids what 0006 rejected: 0006 assumed the push had to be
reliable, which is what needs the outbox entry, the acknowledgement, and
the fencing. A best-effort hint needs none of them, because both safety
and liveness already hold without it:

- Safety. The PSP reports only a status copied from a `StatusReply`, and
  the switch sends a terminal status only after it is durable. A terminal
  state never changes (I5), so a terminal status is a stable fact, by the
  same argument that lets the switch act on a late `CREDITED` in
  `CREDIT_UNCERTAIN`. Whenever a copy arrives, lost, duplicated, delayed, or
  reordered behind any poll answer, it says what every later answer will
  say. The PSP ignores it once terminal, and for a transaction it does not
  own.
- Liveness. The PSP keeps exactly one retry or poll timer per transaction
  (ADR 0012) until it holds a terminal status, as before. The switch still
  has at most one outstanding request per transaction; the notification
  is not one.

Sending before the commit would break safety: a crash in that commit
leaves the PSP with an outcome the switch does not hold. Mutation M16 does
exactly this, and I5 catches it.

Cost: one extra message per payment, and a second copy of the outcome when
a poll answer and the notification cross. The happy path no longer waits
for a poll interval.

Rejected:

- A reliable push with an outbox entry (ADR 0006's reading of a push).
- Shortening the poll interval instead: more messages for every payment
  and a higher p99 under load.
