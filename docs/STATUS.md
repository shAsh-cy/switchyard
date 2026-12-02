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
| 2 Integration (H, I, J) | in progress: H (mutations), I (WASM and web), J (storage parity, API e2e, benchmarks) running |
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
