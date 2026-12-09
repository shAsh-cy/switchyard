# Quality gates

Coverage, duplication, and Lighthouse budgets: what is measured, how, and
the figures at the time of writing. `make coverage` is part of `make full`;
`make lighthouse` runs on its own and in CI (`.github/workflows/quality.yml`).

## make coverage

`scripts/coverage.sh` runs every part below, even after a failure, prints a
table per part, writes `coverage/summary.json` (git-ignored), and exits
non-zero when any gate fails.

| Gate | Minimum | Where the minimum is set |
|---|---|---|
| Go statement coverage of `internal/`, total | 80% | `GO_COVERAGE_MIN` in the Makefile |
| Web line coverage of `web/src/engine` | 80% | `test.coverage.thresholds` in `web/vite.config.ts` |
| Duplicated lines in Go | at most 3% | `tools/jscpd/go.json` |
| Duplicated lines in TypeScript | at most 3% | `tools/jscpd/ts.json` |

### Go

Statements of every package under `internal/` count, test helper packages
(`coretest`, `apitest`, `runtimetest`, and so on) included. The tests of
the whole module (`./...`, so `cmd/` tests count too) run with
`-coverpkg=./internal/...` in three builds:

1. the default build;
2. `-tags mutation`;
3. `-tags pg` for `internal/pgstore`, `internal/runtime`, `internal/api`, and
   `cmd/switchyard-server`, under `scripts/with-postgres.sh`.

`tools/covreport` merges the three text profiles. A block is identified by
file and position, so a file compiled in several builds counts once, and a
block is covered if any build ran it. Files present in only one build (the
mutation hooks, the pg tests' targets) count in that build.

The pg build runs when the Makefile's `HAVE_PG` is set (Docker, local
PostgreSQL binaries, or `SWITCHYARD_TEST_DATABASE_URL`). Without
PostgreSQL the part prints `SKIP` and the pg-only paths count as not
covered; with `REQUIRE_PG=1` (CI) it fails instead. `make pg-parity`
(`-tags 'pg mutation'`, up to 30 minutes) is not part of the coverage run.

### Web

`npm run coverage` (vitest with `@vitest/coverage-v8`) runs the unit tests
and measures every `.ts` and `.tsx` file under `src/engine`, test files
excepted, whether a test imports it or not. The Playwright suite does not
count.

### Duplication

jscpd (pinned in `web/package.json`) with its default detection settings:
a clone is at least 5 lines and 50 tokens, exact match. Go and TypeScript
are measured separately, each against its own 3% limit.

| Set | Included | Excluded |
|---|---|---|
| Go | every `.go` file in the repository, tests included | `testdata/` (analyzer inputs and fixtures), `web/` |
| TypeScript | every `.ts` and `.tsx` file under `web/`, tests included | `web/src/gen/` (generated), `web/dist/`, `node_modules/` |

jscpd skips files with no code to compare (for example the `doc.go` files
and `vite-env.d.ts`), so its file counts are slightly below `git ls-files`.

## make lighthouse

`scripts/lighthouse.sh` builds the web app (after `make wasm`), serves
`web/dist` with `vite preview` and the headers of the deployment
(`web/vite.config.ts` reads them from `deploy/cloudflare/_headers`), starts
Playwright's Chromium headless, and runs Lighthouse against
`http://localhost:4174/` five times. Nothing outside localhost is
contacted. The run with the median performance score is written to
`web/lighthouse/report.json` (committed); the budget applies to it.

Settings (`web/lighthouse/config.json`): Lighthouse defaults, so the
mobile form factor with simulated throttling; categories performance,
accessibility, best practices, and SEO; no full-page screenshot.

| Budget | Minimum |
|---|---|
| Performance | 95 |
| Accessibility | 95 |

The budget is set in `scripts/lighthouse.sh` and, explicitly, in the
`lighthouse` job of `.github/workflows/quality.yml`.

## Figures

Measured at commit `5797f58` on the machine in docs/STATUS.md, in a fresh
clone by `make full` (load about 2.5), and Lighthouse at `11a8ebf` (same
code as `5797f58`, load about 1.5 to 2.4).

### make coverage: passes

| Gate | Value |
|---|---|
| Go statements, `internal/` | 92.6% (5,418 of 5,852) |
| Web lines, `web/src/engine` | 94.8% (4,999 of 5,273) |
| Duplicated lines, Go | 0.61% (247 of 40,485 lines in 267 files, 30 clones) |
| Duplicated lines, TypeScript | 0.37% (107 of 28,612 lines in 164 files, 13 clones) |

No Go package is below 80%. `internal/api/apitest` went from 78.6% to 100%
in iteration 1, by tests of its own.

Web engine files below 80% of lines: `wasm/browser.ts` 0%,
`wasm/simWorker.ts` 0%, `model/eventFields.ts` 29.7%,
`model/explain.ts` 55.9%, `model/describe.ts` 61.8%, `url/navigator.ts`
75%. The two `wasm` files run only in a browser worker and are exercised
by the Playwright suite, which does not count.

Largest clones: Go, 19 lines between `internal/api/memrepo/memrepo.go` and
`internal/api/pgrepo/ledger.go`; TypeScript, 23 lines between two test
files (`EvidenceStrip.test.tsx` and `Narration.test.tsx`).

The two layout sweeps in `stories.layout.test.ts` have a 30 s timeout:
each draws every view of one story at one size and checks every layout
rule. Alone a sweep takes 0.2 to 1.8 s with or without coverage; in the
full coverage run one took 11 s against the default 5 s.

### make lighthouse: passes

Lighthouse 13.7.0, mobile. Five runs, performance 73, 98, 100, 100, 100;
the median run (committed) scores:

| Category | Score |
|---|---|
| Performance | 100 (budget 95) |
| Accessibility | 100 (budget 95) |
| Best practices | 100 |
| SEO | 91 |

In the median run total blocking time is 60 ms, first and largest
contentful paint 0.8 s, layout shift 0.001. The SEO audit that fails is
`robots.txt` (the preview serves the app page for it). On this shared
machine the same build has scored from 73 to 100 with load; the first of
five runs is usually the lowest.
