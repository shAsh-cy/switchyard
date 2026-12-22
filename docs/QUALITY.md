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
(`-tags 'pg mutation'`, up to 90 minutes) is not part of the coverage run.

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

## Hook count

`scripts/hook-count.sh` counts the React hooks called in the web app's
source (`web/src`, tests and generated files excepted), by name. It is a
measurement, not a gate: DESIGN.md asks for state in engine classes and
hooks only where a component needs one, and the count shows whether the
code moved that way.

## Figures



Measured at commit `caeca9a` on the machine in docs/STATUS.md by
`make coverage` (load average 12 to 14), web coverage again at `76bf7c2`
after a test was added. "Before" is the previous record, at `5797f58`.

### make coverage: passes

| Gate | Before | After |
|---|---|---|
| Go statements, `internal/` | 92.6% (5,418 of 5,852) | 93.3% (6,093 of 6,532) |
| Web lines, `web/src/engine` | 94.8% (4,999 of 5,273) | 96.9% (7,246 of 7,479) |
| Duplicated lines, Go | 0.61% (247 of 40,485 lines in 267 files, 30 clones) | 0.71% (320 of 45,311 lines in 296 files, 40 clones) |
| Duplicated lines, TypeScript | 0.37% (107 of 28,612 lines in 164 files, 13 clones) | 0.80% (328 of 41,025 lines in 228 files, 33 clones) |

The PostgreSQL build ran (nothing skipped). No Go package is below 80%.
The web engine code added since the previous record is above 90% of
lines in each of its folders: `payment` 99.1%, `yard` 95.6% (its key's
samples 100%), `playback` 97.0%, `session` 97.0%.

Web engine files below 80% of lines: `wasm/browser.ts` 0%,
`wasm/simWorker.ts` 0%, `model/eventFields.ts` 29.7%,
`model/explain.ts` 55.9%, `model/describe.ts` 69.6%. The two `wasm`
files run only in a browser worker and are exercised by the Playwright
suite, which does not count.

Largest clones: Go, 16 lines between `cmd/switchyard-server/main_test.go`
and `main_pg_test.go`; TypeScript, 23 lines between two test files
(`playback/controller.test.ts` and `yard/renderer.test.ts`).

### Hook count

| Hook | Before (`b26974b`) | After (`76bf7c2`) |
|---|---|---|
| `useState` | 51 | 41 |
| `useEffect` | 34 | 22 |
| `useRef` | 32 | 27 |
| `useMemo` | 13 | 1 |
| `useCallback` | 6 | 0 |
| `useLayoutEffect` | 4 | 3 |
| `useDeferredValue` | 3 | 0 |
| `useSyncExternalStore` | 3 | 2 |
| `useId` | 5 | 7 |
| `useContext` | 1 | 1 |
| the app's own hooks (`useStore`, `useServices`, `useMediaQuery`, and others) | 50 | 66 |
| total | 202 | 170 |

Over the same span the recorder gained the yard, its key, and the train
graph. Effects that only derived a value from props or state became plain
computation or engine state; memoisation that no measurement asked for
was removed; views read engine state through `useStore` (an external
store subscription) instead of copying it into component state.

### make lighthouse

On a GitHub-hosted runner (`quality` workflow, run 49514290924, at
`88b9f02`), Lighthouse 13.7.0, mobile, five runs: performance 93, 96,
98, 92, 98. The median run:

| Category | Before (`11a8ebf`, this machine) | After (`88b9f02`, hosted runner) |
|---|---|---|
| Performance | 100 | 96 (budget 95) |
| Accessibility | 100 | 100 (budget 95) |
| Best practices | 100 | 100 |
| SEO | 91 | 91 |

| Metric | Before | After |
|---|---|---|
| First contentful paint | 0.8 s | 0.8 s |
| Largest contentful paint | 0.8 s | 0.8 s |
| Total blocking time | 60 ms | 230 ms |
| Cumulative layout shift | 0.001 | 0.003 |

The page now carries its first story's trace (ADR 0030), so the run is
decoded and the yard and its steps paint in the first frame; without it
the phone's step list painted a frame later and Lighthouse's simulation
put largest contentful paint at 2.8 s (performance 96 with a 2.8 s
paint on the same runner at `facda0f`). The decoding now runs before the
first render, which is most of the higher blocking time and why two of
the five runs fell below 95. The SEO audit that fails is `robots.txt`
(the preview serves the app page for it).

On this shared machine `make lighthouse` failed its budget at the same
code (performance 74 to 89 at load average 11 to 16, blocking time 409
to 1,469 ms, largest contentful paint 0.76 s); the same build has scored
from 73 to 100 here with load, so the hosted runner's figures stand.

## make e2e-budgets

Time budgets depend on the machine, so the correctness gate does not
assert them. `make e2e` (and `make full`) runs the browser tests that
measure frame times, the first playing frame and the caught bug's playing
time, and logs the numbers; `make e2e-budgets` runs only those tests,
tagged `@budget`, with `E2E_BUDGETS=1`, and asserts the budgets: p95
frame times under one 60 fps frame for the yard and the train graph, the
first playing frame under 1.5 s, and the caught-bug story under 20 s. It
runs in the `browser-budgets` job of `.github/workflows/quality.yml` and
should be run locally only on a quiet machine. Unit tests assert work done
(draw calls, items laid out), not milliseconds.
