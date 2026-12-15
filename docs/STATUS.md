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
| 1 | 1,000,000 seeds with random fault mixes, no violation: 28,884,081,614 events, 27,547,183 virtual seconds, on a GitHub-hosted runner (4 workers, 62 minutes) at `facda0f` (web/src/gen/soak.json); a second search of 3,417,955 seeds from 20261215000000 found none either (`nightly` workflow, 3.5 hours) | `switchyard-sim search --count 1000000 --start 100000000001 --profile swarm --json` |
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
given to WSL2, Linux 6.6, Go 1.27.4, Node 26) unless the row says
otherwise. The machine ran unrelated jobs, so latency and Lighthouse
figures moved between runs by more than some margins below; each source
file records the load it was measured at.

| What | Value | Command |
|---|---|---|
| Simulator, real actors, mixed faults | 220.6 seeds/s, 6.44 million events/s on 6 workers | `make bench` |
| Simulator event loop, fake actors | 3,569,423 events/s, 0 allocations per event | `make bench` (`BenchmarkEventLoop`) |
| API throughput, concurrency 1 / 16 / 64 | 31.9 / 279.6 / 805.3 payments/s | `make bench` |
| API latency p50, concurrency 1 / 16 / 64 | 30.3 / 57.3 / 78.6 ms | `make bench` (median of 5 runs) |
| API latency p99, concurrency 1 / 16 / 64 | 48.5 / 74.3 / 116.9 ms | `make bench` (median of 5 runs) |
| Switch terminal commit to HTTP response, p50 | 4.3 ms | `make bench` |
| Database round trips per payment | 12.2 | `make bench` (TCP proxy count) |
| Retry storm, 400 payments | 1,680 duplicate debits with a new idempotency key per request, 0 with one key per payment | `make bench` |
| Initial JavaScript | 152.2 KB gzip (budget 180 KB) | `cd web && npm run build && npm run size` |
| WebAssembly module | 745.5 KB brotli (budget 1.5 MB) | `make wasm && cd web && npm run build && npm run size` |
| Time to first playing frame | 363 ms, median of 3 cold loads | `make e2e` (web/e2e/report.json) |
| Browser bug hunt | 78.8 seeds/s on 4 workers (M09, calm profile) | `make e2e` |
| Timeline frame cost, 106,459 events | 2.19 ms mean, 3.3 ms p95 | `make e2e` (`?bench=timeline`) |
| Lighthouse, mobile profile with simulated throttling | performance 100, accessibility 100 (median of 5 runs) | `make lighthouse` (web/lighthouse/report.json) |
| Go statement coverage of `internal/` | 92.6% (gate 80%) | `make coverage` |
| Duplicated code | 0.61% Go, 0.37% TypeScript | `make coverage` ([QUALITY.md](QUALITY.md)) |

The full benchmark output, with the machine and commit, is in
[BENCHMARKS.md](BENCHMARKS.md).

### Server targets

| Target | Limit | Measured |
|---|---|---|
| Switch terminal commit to response, p50, concurrency 1 | 5 ms | 4.3 ms |
| p50 at concurrency 1 | sequential durable commits on the happy path times the median commit, plus 10 ms (38.8 ms) | 30.3 ms |
| p99 at concurrency 16 | 100 ms | 74.3 ms |
| Database round trips per payment | 16 | 12.2 |

All four were met in the recorded run. The same code missed two of them in
a run a few hours earlier on the same machine (7.7 ms and 155.0 ms), when
the median durable commit took 4.8 ms instead of 2.9 ms. The margin
depends on how fast the disk commits, so treat the targets as met on this
machine, not with room to spare. An earlier target of 50 ms p99 at
concurrency 16 was retired: it was not reachable while the payment
needed ten sequential durable commits.

### Numbers measured in CI

GitHub's hosted runners are shared machines of varying speed, so the
table above is not compared against them. There the benchmark and
Lighthouse jobs publish their numbers as workflow artifacts and fail only
on a gross regression: Lighthouse performance below 80 (95 locally), or
simulator throughput per core or the event loop's cost more than 4 times
worse than docs/BENCHMARKS.md. Measured on hosted runners at commit
`181e73e`:

| What | Value | Where |
|---|---|---|
| Lighthouse, production build served locally on the runner | performance 100, accessibility 100 in each of 5 runs | `quality` workflow, `lighthouse` artifact |
| Golden hashes and determinism | identical on ubuntu-latest (amd64), macos-latest (arm64), windows-latest (amd64) | `check` workflow, `determinism` jobs |
| Live demo, https://switchyard-2td.pages.dev | Lighthouse mobile profile: performance 100, accessibility 100, best practices 100 in each of 5 runs; headers, compressed WebAssembly, first frame and caught-bug deep link checked | `deploy-demo` workflow at `64bbdb2`, `lighthouse-live` artifact |
| Docker image with PostgreSQL | one payment per scenario reached its expected outcome; audit passed | `docker` workflow |

## Known limitations

- **One equivalent mutation.** Removing the bank's inbox deduplication
  (M01) is not detected, because the bank's per-payment state already
  refuses a second apply. The inbox stays as defence in depth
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
- **Performance figures come from one shared machine.** See the note above
  the measured numbers.
- **History.** Three commit subjects on `main` exceed 72 characters and a
  few early commits do not pass the full gate on their own; `main` is
  never rewritten.

## Follow-ups

1. A mutation that only the bank inbox can catch, or remove the inbox.
2. Host the sandbox API (the steps are in [DEPLOY.md](DEPLOY.md)) and
   observe the hosted proxy's forwarded addresses.

## detlint exceptions

| Location | Rule | Reason |
|---|---|---|
| `internal/core/ordered/ordered.go` | maprange | collects keys that are sorted before use |
