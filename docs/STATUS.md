# Status

A later session must be able to resume from this file alone. Update it at
every gate.

## Environment

| Item | Value |
|---|---|
| Go | 1.27.4 (`~/.local/go`) |
| Node / npm | 26.14.0 / 11.21.3 (nvm) |
| Docker | not available. PostgreSQL 16.15 runs instead from user-local binaries in `~/.cache/switchyard/pg` (`scripts/install-local-postgres.sh`, no root); `scripts/with-postgres.sh` starts a throwaway cluster per test run |
| Playwright system libraries | partially present; Chromium may not launch. To be verified when the e2e suite lands |
| Pinned Go tools | `~/.cache/switchyard/bin` (`make tools`) |

## Phases

| Phase | State |
|---|---|
| 0 Contracts | done |
| 1 Parallel build (A to G) | in progress: A, B, D, G merged; C, E, F running |
| 2 Integration (H, I, J) | not started |
| 3 Hardening | not started |

## Done

- Phase 0: module, layout, core contracts, mutation set, reference Storage
  and conformance suite entry point, normative docs, ADRs 0001 to 0012,
  Makefile, lint configuration, web dependency lock.

- Phase 1 merged: A core protocol (ledger, bank, switch, PSP, coretest
  harness), B simulator, D PostgreSQL storage, G tooling (detlint rules,
  gents check, CI, deploy, DEPLOY.md).
- Contract fix: events are published with the batch that makes them durable
  (ADR 0013). `core.Backoff` moved into core.

## Make targets

`make help` lists every target. `make gen-check` (part of `make check`)
fails when generated TypeScript is stale.

## Known issues

- `compose.yaml` and `deploy/Dockerfile` have not been exercised: Docker is
  not installed on the build machine.
- `make pg-test` needs `internal/runtime` (workstream F) before it passes.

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
