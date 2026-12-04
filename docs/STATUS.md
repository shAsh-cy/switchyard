# Status

A later session must be able to resume from this file alone. Update it at
every gate.

## Environment

| Item | Value |
|---|---|
| Go | 1.27.4 (`~/.local/go`) |
| Node / npm | 26.14.0 / 11.21.3 (nvm) |
| Docker | not available. PostgreSQL 16.15 runs instead from user-local binaries in `~/.cache/switchyard/pg` (`scripts/install-local-postgres.sh`, no root); `scripts/with-postgres.sh` starts a throwaway cluster per test run |
| Playwright system libraries | libnspr4, libnss3, libasound2t64 were missing; unpacked without root into `~/.cache/ms-playwright/syslibs`. `make e2e` adds them to `LD_LIBRARY_PATH` when present |
| Pinned Go tools | `~/.cache/switchyard/bin` (`make tools`) |

## Phases

| Phase | State |
|---|---|
| 0 Contracts | done |
| 1 Parallel build (A to G) | done: all seven merged; gate `make check` passed on main (2 min 39 s, smoke 10,551 seeds, no violation) |
| 2 Integration (H, I, J) | done: all merged; gate `make full` passed (exit 0) |
| 3 Hardening | not started |

## Done

- Phase 0: module, layout, core contracts, mutation set, reference Storage
  and conformance suite entry point, normative docs, ADRs 0001 to 0012,
  Makefile, lint configuration, web dependency lock.

- Phase 1 merged: A core protocol (ledger, bank, switch, PSP, coretest
  harness), B simulator, D PostgreSQL storage, G tooling (detlint rules,
  gents check, CI, deploy, DEPLOY.md).
- F sandbox server merged: runtime with group commit and per-link HMAC,
  API on memory and PostgreSQL repositories, scenario payees, audit command,
  read-your-writes fix (Projector.Sync).
- C invariants, trace, CLI and E web UI (on the fixture engine) merged.
- Simulator: tight-timeouts fault family added (swarm, and a `timeouts`
  profile), because no seed previously reached CREDIT_UNCERTAIN, tombstones,
  cancels, or ALREADY_CREDITED.
- Contract fix: events are published with the batch that makes them durable
  (ADR 0013). `core.Backoff` moved into core.

- H mutation suite merged: hooks M01 to M10, tools/mutdiff, the
  mutation-table command, docs/MUTATIONS.md and web/src/gen/mutations.json
  from a real full run (20 searches, 200,000 seeds or 60 s each). Every
  mutation detected in 20 of 20 searches except M08 (19 of 20).

- I WASM and web integration merged: cmd/switchyard-wasm (glue over
  world.Hunt and world replay), a worker pool of up to 4 sharing one compiled
  module, a fallback engine on bundled traces, and real recorded fixtures from
  scripts/record-fixtures.sh.

- J merged: pluggable simulator storage (`sim.Config.Storage`), storage
  parity (WAL, memstore and pgstore give identical traces under
  crash-before-commit faults), the full sandbox flow on PostgreSQL, EXPLAIN
  checks on every hot API statement, and cmd/switchyard-load.

### Missed target: API latency

The build brief asks for p99 at most 50 ms at concurrency 16. Still not met.
Measured by `make bench` (docs/BENCHMARKS.md), before and after the phase 3
performance pass:

| Concurrency | Before: payments/s, p99 | After: payments/s, p99 |
|---|---|---|
| 1 | 12.7, 115.9 ms | 12.6, 116.7 ms |
| 16 | 40.1, 508.6 ms | 163.8, 138.6 ms |
| 64 | 28.8, 3035.5 ms | 384.8, 323.5 ms |

Database round trips per payment went from 39.1 to 28.1.

The serialisation point was the read-model projector: one goroutine wrote
each observation in its own fsync'd transaction (about 5 ms, nine
observations per payment), so it capped the server near 40 payments/s, and
the API's waiters woke only after its backlog. It was found with temporary
timing spans and pprof block profiles (not committed): `Projector.Sync` and
the tracker wait dominated blocked time while the CPU was mostly idle. The
projector now writes everything queued with one batched `ReadModel.Apply`.

Why 50 ms is still out of reach on this machine: the happy path is seven
durable commits in sequence (switch, bank, switch, bank, switch, bank,
switch), each about one pgstore Update (4.4 ms, see Measured numbers), and
the PSP learns the outcome only at its next Status poll; its first poll
fires 50 to 100 ms after Pay (`PollBase` 100 ms, floor `PollBase`/2), so no
payment can complete in under 50 ms with the default configuration. The API
adds the idempotency Begin, the PSP's submit commit, the read-model batch,
and Complete. Lowering `PollBase` in the server trades latency at
concurrency 16 against throughput at 64, because the extra polls queue at
the switch; it was tried and not adopted. Reaching 50 ms needs a protocol
change (for example the switch reporting a terminal status to the PSP
instead of the PSP polling, see ADR 0006) or storage with faster durable
commits.

### Fixed: idempotency key held after a cancelled request

A cancelled request could leave its key locked for 21 s: Begin ran under the
request context, so a commit cut short left the record stored but reported an
error. Begin now ignores the client's cancellation, and a request whose client
has gone releases its key instead of storing a response nobody read. The lock
also used to end (21 s) before the handler's worst case (about 33 s), which
let a retry run the payment concurrently; it now lasts `Config.LockTimeout`,
which counts every bounded step the handler takes while holding the key, and
the handler's execution runs under a matching deadline. Tests:
`TestCancelledRequestReleasesKey`, `TestRetryDoesNotTakeOverRunningRequest`.

## Make targets

`make help` lists every target. `make gen-check` (part of `make check`)
fails when generated TypeScript is stale.

## Known issues

- `compose.yaml` and `deploy/Dockerfile` have not been exercised: Docker is
  not installed on the build machine.
- The sandbox read model is asynchronous: observations still queued when the
  process stops, or from a commit whose outcome is unknown, are lost from the
  read model (documented on internal/runtime Projector). The journal remains
  the record of truth and `switchyard-server audit` verifies it.
- M08 (fresh msg_id per retry) is caught by I8, not by the expected I2: the
  bank's per-transaction state table refuses the second apply even when the
  inbox does not recognise the retry, so the bug stalls payments instead of
  double-applying. Under M08 the WAL view grows by sorted insert and long runs
  slow down; one of 20 searches hit the 5,000,000-event limit. Phase 3
  performance pass should make the WAL view cheaper.
- So far no simulator run has found a violation in unmutated code. The one
  protocol flaw found during the build (ADR 0013) was found by a randomised
  unit test in internal/core, not by the simulator, so docs/FOUND_BUGS.md has
  no entries yet.

## detlint exceptions

| Location | Rule | Reason |
|---|---|---|
| `internal/core/ordered/ordered.go` | maprange | collects keys that are sorted before use |

## Measured numbers

Preliminary component measurements reported by workstreams; not yet in
docs/BENCHMARKS.md, which `make bench` will generate.

| What | Value | Command |
|---|---|---|
| pgstore Update latency, WSL2, fsync on | about 4.4 ms/op | `./scripts/with-postgres.sh go test -tags pg -run '^$' -bench Update -benchtime 3000x ./internal/pgstore/` |
| Simulator loop with ping-pong fake actors | about 3.0M to 3.3M events/s, 0 allocs/op | `go test -run xxx -bench . -benchmem ./internal/sim/` |
| Simulator allocation budget with fake actors | 0.000086 allocs/event | `go test -run AllocationBudget -v ./internal/sim/` |
| Unmutated search, swarm, real actors | 11,044 seeds in 60 s on 6 workers, no violation | `switchyard-sim search --duration 60s --start 1 --profile swarm` |
| Unmutated search, timeouts profile | 9,051 seeds in 40 s on 6 workers, no violation | `switchyard-sim search --duration 40s --start 1 --profile timeouts` |
| Web initial JavaScript | 101.7 KB gzip (budget 180 KB) | `cd web && npm run build && npm run size` |
| Timeline frame cost, 106,459 events | about 3 ms mean, 5 ms p95 | `make e2e` (`?bench=timeline`) |
| WASM module size | 3,485,499 B raw, 733,507 B brotli (budget 1.5 MB brotli) | `make wasm` then `cd web && npm run size` |
| Web initial JavaScript after WASM integration | 106.3 KB gzip (budget 180 KB) | `cd web && npm run build && npm run size` |
| Time to first playing frame (bundled trace) | 541 ms | `make e2e` |
| Time to WASM ready | 644 ms | `make e2e` |
| Browser hunt throughput, M09, calm profile | 93.9 seeds/s on 4 workers | `make e2e` |
| API load, concurrency 1 / 16 / 64 | 12.6 / 163.8 / 384.8 payments/s; p99 116.7 / 138.6 / 323.5 ms | `make bench` |
| Database round trips per payment | 28.1 | `make bench` (TCP proxy count) |
| Retry storm, 400 payments | 1975 duplicate debits with a new key per retry, 0 with reused keys | `make bench` |
| Native and WASM parity | 26 cases identical (state hash, trace SHA-256, violating seed) | `make wasm-parity` |
