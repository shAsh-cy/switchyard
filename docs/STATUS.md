# Status

What Switchyard claims, the evidence for each claim, the numbers it
measured with the command that produced each one, and what it does not do.

## What the project claims

1. The payment protocol (a PSP, a switch, and banks exchanging messages)
   keeps eleven invariants ([INVARIANTS.md](INVARIANTS.md)): every ledger
   balances and money is conserved, no message is applied twice, no
   account is overdrawn, a payment moves both sides or neither, and every
   payment reaches one final outcome that never changes and that every
   party agrees on, and one tenant never reaches another's accounts.
   They hold under message loss, duplication, reordering,
   partitions, crashes at any point of a write, writes that land after a
   restart, and clock offsets, drift and jumps.
2. The checkers that watch for those failures catch realistic bugs, not
   only the ones they were written for.
3. A run is fully determined by its seed and configuration: the same trace
   and state hash on every run, on every operating system, natively and in
   WebAssembly.
4. The production storage (PostgreSQL) behaves like the simulated storage
   the evidence was gathered on.

## Evidence

| Claim | Result | Command |
|---|---|---|
| 1 | 1,000,000 seeds with random fault mixes, no violation: 28,884,081,614 events, 27,547,183 virtual seconds, on a GitHub-hosted runner (4 workers, 62 minutes) at `303f28f` (web/src/gen/soak.json); a second search of 3,417,955 seeds from 20261215000000 found none either (`nightly` workflow, 3.5 hours) | `switchyard-sim search --count 1000000 --start 100000000001 --profile swarm --json` |
| 1 | 60 s search on the production build finds no violation (about 12,000 seeds) | `make smoke` |
| 2 | 18 of 19 injected bugs detected in 20 of 20 searches each; M01 in 0 of 20, an equivalent mutation ([ADR 0017](adr/0017-keep-the-bank-inbox.md)) | `make mutation-table`, [MUTATIONS.md](MUTATIONS.md) |
| 2 | one real bug found by the simulator in the unmutated code and fixed: writes that land after recovery ([ADR 0015](adr/0015-fence-writes-across-recovery.md)) | [FOUND_BUGS.md](FOUND_BUGS.md) |
| 3 | byte-identical traces and state hashes across runs, with and without injected bugs | `make determinism` |
| 3 | event counts, trace SHA-256 and state hashes pinned in golden files, checked on Linux amd64, macOS arm64 and Windows amd64 in CI | `go test -tags mutation ./cmd/internal/world -run TestGolden` |
| 3 | identical state hash, trace SHA-256 and violating seed natively and in WebAssembly under Node | `make wasm-parity` |
| 4 | identical traces with the simulator's write-ahead log, the in-memory store, and PostgreSQL, under crash-before-commit faults | `make pg-parity` |
| 4 | every implementation of the storage contract passes the same conformance suite | `make pg-test` |

## Measured numbers

Measured on one developer machine (AMD Ryzen 7 7840HS, 6 logical CPUs
given to WSL2, Linux 6.6, Go 1.27.5, Node 26) unless the row says
otherwise, on 2026-12-15 while v1.0.0 was prepared (no simulator or
server change in that time). The machine ran unrelated jobs throughout
(load average 7 to 17; another project's three workers held half its
CPUs), so throughput, latency and Lighthouse figures here are lower than
on an idle machine; each source file records its commit, and the CI table
below has figures from dedicated runners.

| What | Value | Command |
|---|---|---|
| Simulator, real actors, mixed faults | 116.1 seeds/s, 3.35 million events/s on 6 workers (220.6 seeds/s on a quiet run of the previous release) | `make bench` |
| Simulator event loop, fake actors | 3,243,492 events/s, 0 allocations per event | `make bench` (`BenchmarkEventLoop`) |
| Actor allocations per simulated event, real actors | calm 0.0116, retention 0.2242 (0.1975 and 2.1665 before the allocation work) | `go test ./cmd/internal/world -run TestRealActorAllocationBudget -v` |
| API throughput, concurrency 1 / 16 / 64 | 32.7 / 183.1 / 490.1 payments/s | `make bench` |
| API latency p50, concurrency 1 / 16 / 64 | 29.9 / 86.4 / 128.5 ms | `make bench` (median of 5 runs) |
| API latency p99, concurrency 1 / 16 / 64 | 42.6 / 133.8 / 214.7 ms | `make bench` (median of 5 runs) |
| Switch deciding commit to HTTP response, p50 | 4.9 ms | `make bench` |
| Database round trips per payment | 10.6; 1.0 per read of a payment, an account, or the account list | `make bench` (TCP proxy count) |
| Retry storm, 400 payments | 1,839 duplicate debits with a new idempotency key per request, 0 with one key per payment | `make bench` |
| Initial JavaScript | 156.3 KB gzip (budget 180 KB) | `cd web && npm run build && npm run size` |
| WebAssembly module | 759.0 KB brotli (budget 1.5 MB) | `make wasm && cd web && npm run build && npm run size` |
| Time to first playing frame | 192 ms, median of 3 cold loads; simulator ready at 390 ms (GitHub-hosted runner) | `make e2e` (web/e2e/report.json) |
| The caught bug, from one click to the alarm | 16.1 s at normal speed (budget 20 s) | `make e2e` (`yard.spec.ts`) |
| Yard frame cost, every frame of the bug story | 0.68 ms mean, 0.9 ms p95 at rest; 0.37 ms mean, 0.6 ms p95 moving; 60 fps (GitHub-hosted runner) | `make e2e` (`?bench=yard`) |
| Timeline frame cost, 106,965 events | 0.97 ms mean, 1.1 ms p95 (GitHub-hosted runner) | `make e2e` (`?bench=timeline`) |
| Browser bug hunt | 101.1 seeds/s on 4 workers (M09, calm profile, GitHub-hosted runner) | `make e2e` |
| Go statement coverage of `internal/` | 93.3% (gate 80%) | `make coverage` |
| Web line coverage of `web/src/engine` | 96.9% (gate 80%) | `make coverage` |
| Duplicated code | 0.71% Go, 0.80% TypeScript | `make coverage` ([QUALITY.md](QUALITY.md)) |
| React hooks in the web app | 170, from 202 at the start of the yard work | `scripts/hook-count.sh` ([QUALITY.md](QUALITY.md)) |

The full benchmark output, with the machine and commit, is in
[BENCHMARKS.md](BENCHMARKS.md).

### Server targets

| Target | Limit | Measured |
|---|---|---|
| Switch deciding commit to response, p50, concurrency 1 | 5 ms | 4.9 ms |
| p50 at concurrency 1 | sequential durable commits on the response path times the median commit, plus 10 ms (38.3 ms) | 29.9 ms |
| p99 at concurrency 16 | 100 ms | 133.8 ms, not met |
| Database round trips per payment | 16 | 10.6 |

Three of four were met. The p99 at concurrency 16 was missed in this run
and the one before it (119.4 ms), with durable commits at 3.5 ms median
at concurrency 1 and 7.1 ms at 16, against 2.9 ms and 3.8 ms when the
previous release met it with 74.3 ms. Run back to back on the same
machine, the previous release's server gave 153.6 ms and this one 151.9
ms, and a larger connection pool changed nothing beyond run-to-run
spread: the target depends on how fast the disk commits, and on this
shared machine today it is not met. Since earlier completion
([ADR 0024](adr/0024-report-completion-at-credit-posted.md)) a payment's
response waits for 7 actor commits instead of 9.

### Numbers measured in CI

GitHub's hosted runners are shared machines of varying speed, so the
table above is not compared against them. There the benchmark and
Lighthouse jobs publish their numbers as workflow artifacts and fail only
on a gross regression: Lighthouse performance below 80 (95 locally), or
simulator throughput per core or the event loop's cost more than 4 times
worse than docs/BENCHMARKS.md. Measured on hosted runners at commit
`303f28f` unless the row says otherwise:

| What | Value | Where |
|---|---|---|
| 1,000,000-seed soak | no violation, 28,884,081,614 events, 27,547,183 virtual seconds, 62 minutes on 4 workers, at `303f28f` (same simulator) | `nightly` workflow, run 49500584223, `count` input |
| Lighthouse, production build served locally on the runner | performance 93, 96, 98, 92, 98 (median 96), accessibility 100 in each of 5 runs, at `303f28f` | `quality` workflow, `lighthouse` artifact |
| Golden hashes and determinism | identical on ubuntu-latest (amd64), macos-latest (arm64), windows-latest (amd64) | `check` workflow (Linux, Windows) and `determinism-macos` workflow, `determinism` jobs |
| Live demo, https://switchyard-2td.pages.dev | Lighthouse mobile profile: performance 99 to 100 (median 100), accessibility 100, best practices 100 in each of 5 runs; headers, compressed WebAssembly, first frame and caught-bug deep link checked (4 of 4) | `deploy-demo` workflow, run 49517226158, `lighthouse-live` artifact |
| Docker image with PostgreSQL | one payment per scenario reached its expected outcome; audit passed | `docker` workflow |
| Main-branch gate | passed | `full` workflow |

## Known limitations

- **One equivalent mutation.** Removing the bank's inbox deduplication
  (M01) is not detected, because the bank's per-payment state already
  refuses a second apply, and pruning deletes a payment's record and its
  inbox entries in one commit, so no case was found where only the inbox
  stops a duplicate. The inbox stays as defence in depth
  ([ADR 0017](adr/0017-keep-the-bank-inbox.md)).
- **Clock faults are bounded.** The simulator tests clock offsets up to
  10 s, drift up to 5,000 ppm and jumps up to 5 s. Safety does not depend
  on clocks, but larger faults are not tested.
- **State is pruned only when a retention window is set.** With
  `SWITCHYARD_RETENTION` unset, the default and what `deploy/render.yaml`
  deploys, settled bank, PSP and switch records are kept forever and
  reloaded at every start. With a window, each actor deletes a settled
  payment's records once nothing about it has arrived for that long;
  accounts, balances and the ledger journal are never pruned
  ([ADR 0023](adr/0023-prune-settled-records.md)).
- **The sandbox read model is repaired, not written atomically.** It is
  written asynchronously and can briefly lag the journal; when an actor
  recovers (at every start and after a failed commit) the server replays
  the journal into it before the actor takes input
  ([ADR 0021](adr/0021-repair-read-model-on-recovery.md)). Replayed
  entries carry the recovery time, and intermediate switch transitions
  lost before a crash are not recreated.
- **The sandbox API is not hosted.** The live demo is the static browser
  app; the sandbox runs locally (`make dev`).
- **Forwarded client addresses behind a proxy** are trusted only for the
  configured number of hops (`SWITCHYARD_TRUSTED_PROXY_HOPS`); a hosted
  deployment's proxy behaviour has not been observed.
- **The timeline cannot always label every arrow.** On desktop, a few
  steps of the busiest stories leave one or two arrows without a label;
  the diagram then says how many messages are hidden and the step list
  names every one. On phones the step list is the main view and the
  diagram is an overview that labels only the current step.
- **Interface issues left after the last review round.** Two review rounds
  from screenshots at 1920x1080, 1366x768 and 390x844 in both themes were
  followed by a comprehension test on the caught-bug story, in which a
  reader given only the screenshots named the product, every station's
  role, the cause and the outcome. These remain:
  - the alarm is a red frame, red track and one plate, not a takeover of
    the whole panel;
  - a bank's commit lock has no word beside it, because the bank's label
    place holds the clamp's label; the key explains it;
  - message cars are drawn as light plates over the track in the dark
    theme (dark in the light one) and are the heaviest marks in the yard;
    two cars on one section can hide most of it;
  - in the light theme, unlit signal heads are faint against the panel;
  - on a phone, a departure's message is cut to about ten character cells
    and the full text is in a tooltip, which phones do not show;
  - outcome cells on the departure board are styled two ways: delivered
    and lost as buttons, on the line, delayed and reordered as plain text;
  - in the caught-bug story, the manifests table shows the payer's balance
    returning with a change of 0.00 at the void, while the yard shows
    "hold voided";
  - unexplained to a first reader: "stale" on a deadline plate, "trip N",
    "tips fully at" on the weighbridge, and the trial balance reading 0.00
    while money is not conserved;
  - the story's summary names the violation before step 1;
  - on the train graph, story 3 at 1366 px opens events 71 to 73 with
    1.6 ms of empty plot on the left, and at step 0 every later message
    is drawn faintly.
- **Random seeds: text never overlaps; the other layout rules are tuned
  to the bundled stories.** The yard and the train graph end every frame
  with a pass that hides any text that would overlap text of higher
  priority and counts it in the "N labels hidden" chip (ADRs 0022, 0025,
  0028). The tests "draws no overlapping text in any frame of %s" and
  "draws no overlapping text in any view a reader reaches of %s" check
  it. Run over 200 random seeds of each fault profile in the bundled
  stories' world (one payment, one account, two banks, a 1 s fault phase,
  focused on the payment's own txn), 1,600 of 1,600 seeds pass both, at
  every width and in every frame or view, for two-bank payments (728)
  and payments within one bank (872) alike. A payment within one bank
  failed every seed before v1.1.1: in the yard its two deadlines shared
  one note plate, and the train graph's lane rule read its lanes wrongly
  (a test bug). The stricter layout rules (two car places per section,
  leader length, ruler ticks, unlabelled arrows) still fail on crowded
  runs: on a 40-seed sample, the yard passes 28 of 40 one-bank and 32 of
  40 two-bank seeds, the train graph 17 and 15. When one fails, the run
  still plays and is correct, and no words overlap, but some are hidden:
  a car or a plate's line is left out and counted in the chip, or an
  arrow is drawn without its message name.
- **p99 latency at concurrency 16 missed its 100 ms target** on this
  machine (133.8 ms), following its slower durable commits on the day;
  see Server targets.
- **Lighthouse is close to its budget.** The page carries the first
  story's trace so the yard and its steps paint in the first frame
  (largest contentful paint 0.8 s). The train graph and the yard's
  renderer load after the first script, and the graph draws only on
  screen, after the page is idle. On a GitHub-hosted runner the median of
  5 runs scores 97 against the budget of 95 (runs 94 to 98; total blocking
  time 180 ms, `quality` workflow run 51072272939); one run in five can
  fall just under the budget.
- **Performance figures come from one shared machine,** except the browser
  and Lighthouse figures marked as from a GitHub-hosted runner: the
  development machine stayed loaded by other work throughout the last
  measurement window. See the note above the measured numbers.
- **History.** Three commit subjects on `main` exceed 72 characters and a
  few early commits do not pass the full gate on their own; `main` is
  never rewritten.

## Follow-ups

1. Host the sandbox API (the steps are in [DEPLOY.md](DEPLOY.md)) and
   observe the hosted proxy's forwarded addresses.

## detlint exceptions

| Location | Rule | Reason |
|---|---|---|
| `internal/core/ordered/ordered.go` | maprange | collects keys that are sorted before use |
