# 0018 Group commit is shared code that the simulator runs

Status: accepted; implemented in the simulator and the server (`internal/runtime` runs each drain as one group of `internal/groupcommit`).

Context: the production runtime merges the steps of one actor drain (up to
`Config.MaxDrain` inputs) into one `Storage.Update` and holds every message,
timer, and observation of those steps until that write succeeds
(`internal/runtime`, package documentation). The simulator ran every step
with its own commit, so this batching ran only in the server. docs/DESIGN.md
argued that a group is indistinguishable from the same steps run one at a
time followed by a crash or not, but no run checked the argument, and a bug
in the batching itself (an effect released before the write, a step's
write left out of the merged batch) could not be found by any search.

Decision: the batching is a deterministic package, `internal/groupcommit`,
checked by detlint and the deterministic import allowlist (ADR 0009). Its
`Group` is the `core.Storage` and `core.Network` an actor sees during a
group: `Update` merges each batch into one pending batch; sends, timers, and
direct observations are buffered with the index of the step that produced
them; `Commit` writes the merged batch with one `Update` on the real store
and then releases observations, messages, and timers in step order; a
failed write or `Abort` drops all of them. Events staged with `Batch.Emit`
(ADR 0013) either go to an observer at merge time (the runtime's choice,
which holds them with the other observations) or travel in the merged
batch, so that a store that knows the true outcome of a crashed write (the
simulator's) publishes them exactly when the group is durable.

The simulator runs actors in groups when the profile says so:

- `Profile.GroupMax` (most inputs per group) and `Profile.GroupWindow`
  (longest wait before a group commits). The swarm profile turns grouping
  on for half of its seeds, from its own random stream, so the other fault
  families draw exactly what they drew before. `sim.Config.Group`
  (`switchyard-sim --group on|off`) forces it on or off for any profile.
- A message or timer for a grouped node is not handed to the actor at once.
  It waits in the node's input queue, and the first input of a group
  schedules the group's commit after a delay drawn from `[0, GroupWindow]`.
  At that point the simulator emits each input's `Deliver` or `Timer`
  event, runs the steps (at most `GroupMax`; the rest wait for the next
  group), and commits the group as one write-ahead-log record, to which
  every storage fault applies: torn, before, after, or late.
- A crash drops the whole group. A node crash while inputs wait drops them
  (each queued message gets a `Drop` event). A storage crash in the commit
  drops every buffered effect of every step; what is durable is decided by
  the record's fault, so a torn or late record loses or delays the whole
  group, never part of it. Replies and other messages leave only after the
  group is durable.
- `Recover` runs as a group of one step, as in the runtime: messages it
  re-sends leave after its own commit.

Timers armed in a group are scheduled when the group commits, from the
node's clock at that moment; the simulator commits a group in the same
virtual instant as its steps, so this equals arming them during the step.

Mutation M17 sends a group's messages before its write, which is the bug
the package exists to prevent; the mutation table reports which invariant
catches it.

The runtime uses the same package (phase B of the change), so the code the
simulator searches is the code that batches in production; only the
mailbox (Go channels) and wall-clock timers stay runtime-specific.

Consequences:

- Profiles that group have a digest with a new encoding version (4) that
  appends the two group fields; profiles that do not group keep version 3
  and their digest, so their traces are unchanged.
- Grouping adds up to `GroupWindow` of latency per step in the simulator,
  as the commit wait does in production.

Rejected:

- Simulating groups by delaying only the effects of each step while
  running the step at once. Auditors would then see actor state that is
  not durable yet, and the recovery check would compare it with storage.
- Leaving the batching in `internal/runtime` and modelling it again in the
  simulator. That is a second implementation of the same rule (CONTRIBUTING
  hard rule 1).
