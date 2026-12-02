# Status

A later session must be able to resume from this file alone. Update it at
every gate.

## Environment

| Item | Value |
|---|---|
| Go | 1.27.4 (`~/.local/go`) |
| Node / npm | 26.14.0 / 11.21.3 (nvm) |
| Docker | not available: PostgreSQL conformance, parity, and API end-to-end tests against PostgreSQL are skipped by `make pg-test` and `make pg-parity` |
| Playwright system libraries | partially present; Chromium may not launch. To be verified when the e2e suite lands |
| Pinned Go tools | `~/.cache/switchyard/bin` (`make tools`) |

## Phases

| Phase | State |
|---|---|
| 0 Contracts | done |
| 1 Parallel build (A to G) | not started |
| 2 Integration (H, I, J) | not started |
| 3 Hardening | not started |

## Done

- Phase 0: module, layout, core contracts, mutation set, reference Storage
  and conformance suite entry point, normative docs, ADRs 0001 to 0012,
  Makefile, lint configuration, web dependency lock.

## Known issues

None yet.

## detlint exceptions

| Location | Rule | Reason |
|---|---|---|
| `internal/core/ordered/ordered.go` | maprange | collects keys that are sorted before use |

## Measured numbers

None yet. Every number will be produced by a committed command.
