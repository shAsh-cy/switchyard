# Found bugs

Real bugs found in the unmutated code during this build, with the seed that
exposed each one, its symptom, its root cause, and the fixing commit. Every
seed listed here is in the regression corpus (`testdata/seeds/`) and is
replayed by the determinism and corpus tests.

Injected bugs (mutations M01 to M10) are not listed here; see
[MUTATIONS.md](MUTATIONS.md).

## Found by the simulator

### A write with an unknown outcome could land after recovery

- Found by: the simulator, once its storage fault model included late writes
  (commit `c86fb48`). A protocol review first described the failure for
  PostgreSQL; the simulator then found it in the unmutated actors.
- Seed: `switchyard-sim run --seed 5 --profile crashy`, built from commit
  `c86fb48` (production build, no mutation tag). Result: `VIOLATION I5
  stable outcomes at 13.922020s (event 10410)`: "Switch moved txn 84 out of
  terminal state COMPLETED to CREDIT_POSTED". On that commit, 428 of crashy
  seeds 1 to 600 violated an invariant.
- Symptom: a node whose storage write returned `ErrCrashed` with nothing
  durable yet restarted and moved on; the old write then became durable and
  overwrote newer state. Depending on the step this rewound a terminal
  payment (I5), double-applied a message (I2), or stranded a hold.
- Root cause: the storage contract did not say that a batch written before a
  node's `Recover` must never become durable afterwards, so nothing fenced
  writes from a previous incarnation. With PostgreSQL this happens when a
  timed-out client closes its connection but the server still commits.
- Fix: commit `06bad8f` fences writes in the simulator's store, and [ADR 0015](adr/0015-fence-writes-across-recovery.md)
  states the contract. Mutation M13 removes the fence; with it, seed 5 still
  violates on current code (`switchyard-sim run --seed 5 --profile crashy
  --mutations M13`). The PostgreSQL store implements the same fence: a
  per-node generation that recovery increments and every Update checks
  (`internal/pgstore`, `TestLateCommitOfOldGenerationFails`).

Every other search of the unmutated code run during the build ended without
a violation; the runs and their sizes are recorded in
[STATUS.md](STATUS.md).

## Found by other tests during the build

These were not found by the simulator, so they have no seed. They are listed
because they were real defects in code that was otherwise passing.

### Events lost when a crashed commit was durable

- Found by: a randomised fault test in `internal/core` (protocol workstream).
- Symptom: after a crash in which the storage write became durable but
  `Storage.Update` returned `ErrCrashed`, the bank ledger contained postings
  that no observer had seen. The incremental invariant checkers' mirror
  ledgers diverged from the real ones, so the full-scan auditors would have
  reported violations that did not exist.
- Root cause: actors reported postings and transitions only after `Update`
  returned nil, but a durable commit can still report failure.
- Fix: commit `8192dd6` (events are staged in the batch and published exactly
  when the batch becomes durable). Decision recorded in
  [ADR 0013](adr/0013-events-published-with-durable-batch.md).

### Sandbox reads could miss the caller's own writes

- Found by: the PostgreSQL API test suite, intermittently (1 of 3 runs)
  during integration.
- Symptom: `GET /v1/accounts/{id}` immediately after `POST /v1/sandboxes`
  could return a zero balance with no ledger entries.
- Root cause: the read model is written asynchronously by the runtime's
  projector, and the API answered before the projector had applied the
  opening postings.
- Fix: commit `1774da3` (`Projector.Sync`: the API waits for the read model
  to cover what the actors' replies reported before answering).

### No seed ever reached the deadline paths

- Found by: counting protocol paths in recorded traces during integration.
- Symptom: across five fault profiles, no seed reached `CREDIT_UNCERTAIN`, a
  tombstone, a cancel, or `ALREADY_CREDITED`. The simulator was not
  exercising the paths on which atomicity depends.
- Root cause: with 2 s protocol deadlines, faults rarely delayed a request
  long enough for a deadline to fire.
- Fix: commit `f0d4db7` (a tight-timeouts fault family in swarm profiles and
  a `timeouts` profile). This is a test-coverage defect, not a protocol bug.
