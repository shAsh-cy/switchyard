# Status

A later session must be able to resume from this file alone. Update it at
every gate.

## Iteration 1

Goal: a UI that reads like a finished product, terminal status push to the
PSP, server latency targets stated against the cost of a durable commit, and
the remaining evidence gaps. Priorities: P0 UI overhaul, status push, focused
story runs; P1 server latency and benchmark method, evidence gaps, coverage
and duplication gates; P2 simulating group commit and the idempotency layer.

### Baseline (commit `13d0060`, `make check` passed)

| What | Baseline | Command |
|---|---|---|
| API p50 / p99, concurrency 1 | 69.2 / 159.3 ms | `make bench` (one 10 s run) |
| API p50 / p99, concurrency 16 | 97.1 / 205.2 ms | `make bench` (one 10 s run) |
| API p50 / p99, concurrency 64 | 165.4 / 438.1 ms | `make bench` (one 10 s run) |
| API throughput, concurrency 1 / 16 / 64 | 12.1 / 152.3 / 336.0 payments/s | `make bench` |
| Database round trips per payment | 28.1 | `make bench` |
| Mutation table | 14 of 15 detected in 20 of 20 searches; M01 0 of 20 | `make mutation-table` |
| Initial JavaScript | 107.8 KB gzip | `cd web && npm run build && npm run size` |
| WASM module | 730.3 KB brotli | same |
| First playing frame | 762 ms | `make e2e` |
| Bundled story length | 17,289 and 34,554 events to show one payment | `web/src/fixtures` |

### Progress

| Item | Tier | State |
|---|---|---|
| Terminal status push (section 2) | P0 | done: ADR 0016 supersedes 0006; mutation M16 (pushed before the durable commit) caught by I5 in 20 of 20 searches; golden runs, corpora, fixtures, constants, and mutation table regenerated |
| Focused story runs (4.1) | P0 | done: workload option in CLI, WASM, and URL parameters; `switchyard-sim stories` finds the shortest run per path from the trace, and every story's payment crosses two banks; five stories of 49, 101, 97, 47, and 273 events (testdata/seeds/stories.txt), recorded from profiles that do not group so they stay unchanged by 4.5 |
| UI overhaul (section 5) | P0 | 5.2 foundation, 5.3 recorder, and 5.4 other views merged. Twelve review rounds, each by a fresh reviewer on about 158 screenshots from `make e2e`; rounds 1 to 11 each followed by a fix round. High / medium / low per round: 11/20/9, 8/17/10, 5/15/17, 4/14/16, 7/13/14, 6/15/11, 5/9/18, 3/12/14, 2/8/14, 2/15/15, 3/7/17, 0/11/13. The brief's bar, a last round with no high or medium finding, is not met: round 12 found no high and 11 mediums, left open (Known issues) so the reviewed screenshots match the final code. Each fix round resolved most of its round's findings, and each fresh review found new mediums. Four times a layout test passed over a defect the screenshots showed (planned rather than drawn shapes, canvas sizes the app never used, a missing focus ring); the tests now record the shapes the renderer draws at the sizes listed in web/src/engine/timeline/canvasSizes.ts, which every e2e capture checks, and an e2e check reads the drawn badge boxes in the browser through a test-only probe that the size check keeps out of the production build. 713 web unit tests, 23 e2e specs |
| Server latency and benchmark method (section 3) | P1 | done: stage breakdown, five runs per level, the PSP no longer waits for a poll, the API writes its response and read model during the PSP commit, transitions stamped by a steady clock. Final `make bench` (fresh clone of `5797f58`, load about 2.5): all four targets met, terminal commit to response 4.3 ms, p50 30.3 ms at concurrency 1, p99 74.3 ms at concurrency 16, 12.2 round trips. A run of `84c67db` hours earlier at similar load missed two (7.7 ms and 155.0 ms) with a median actor commit of 4.8 ms against 2.9 ms; see Server targets |
| Evidence gaps (4.2 to 4.4) | P1 | done. M01: new invariant I11 (reply stability) does not detect it; ADR 0017 keeps the inbox and records M01 as an equivalent mutation. Runs without a verdict: tight timeouts scaled retry and poll caps, so stuck payments re-sent every 2.5 ms; caps kept now (M08 seed 2: 5,000,001 events with no verdict, now 137,616 events and an I8 verdict). Stale rapid .fail file deleted. `make e2e` writes web/e2e/report.json (median of 3 cold loads). Soak of the final simulator committed in web/src/gen/soak.json: 1,000,000 seeds, no violation, 29,283,764,055 events. Mutation table regenerated on the final code, clean `a9cd57e`: 16 of 17 detected in 20 of 20 searches, M01 0 of 20 (only wall times changed from `648ad16`) |
| Coverage and duplication gates (section 6) | P1 | done: gates in `make coverage`, part of `make full`; Go 92.6%, web engine 94.8%, duplication 0.61% Go and 0.37% TypeScript (docs/QUALITY.md); `internal/api/apitest` raised from 78.6% to 100%. Lighthouse budget met: median performance 100, accessibility 100 at `11a8ebf` (runs 73, 98, 100, 100, 100, load about 2; report committed; CI job in .github/workflows/quality.yml). A regression to 93 after design rounds 7 to 9 was traced to noise on this machine (73 to 100 for one build); the label layout was made faster with identical output, the timeline draws in the next frame after mount, and sim.wasm compiles in the first simulator worker |
| Group commit and idempotency in simulation (4.5) | P2 | phase A merged: internal/groupcommit (deterministic, detlint), the simulator runs actors in groups and a crash drops the group (ADR 0018, swarm groups on about half its seeds), M17 caught 20 of 20; ADR 0019 makes the PSP record the only idempotency layer. Phase A started before the Server track merged, because it touched only Core-owned code. Phase B merged: each runtime drain is one `groupcommit` group (the runtime's own batching is deleted); the API lease, its table (migration 002), and the 409 are removed, and every request goes to the PSP record; tests cover concurrent same-body and different-body requests and a PSP crash before commit on memrepo and pgrepo with `-race` |

## Environment

| Item | Value |
|---|---|
| Machine | AMD Ryzen 7 7840HS, 6 logical CPUs given to WSL2, Linux 6.6 |
| Go | 1.27.4 (`~/.local/go`) |
| Node / npm | 26.14.0 / 11.21.3 (nvm) |
| Docker | not available. PostgreSQL 16.15 runs from user-local binaries in `~/.cache/switchyard/pg` (`scripts/install-local-postgres.sh`, no root); `scripts/with-postgres.sh` starts a throwaway cluster per run |
| Playwright system libraries | libnspr4, libnss3, libasound2t64 were missing; unpacked without root into `~/.cache/ms-playwright/syslibs`. `make e2e` adds them to `LD_LIBRARY_PATH` when present |
| Pinned Go tools | `~/.cache/switchyard/bin` (`make tools`) |

## Phases

| Phase | State |
|---|---|
| 0 Contracts | done |
| 1 Parallel build (A to G) | done; gate `make check` passed |
| 2 Integration (H, I, J) | done; gate `make full` passed |
| 3 Hardening | done: performance pass, four independent reviews and their fixes, mutation table on current main, soak, docs. Final gate: `make full` in a fresh clone of `9ab2733` passed (exit 0, 11 min 39 s; smoke 13,630 seeds, no violation; 124 web tests, 9 e2e tests; no vulnerabilities or leaks). Iteration 1 final gate: `make full REQUIRE_PG=1` in a fresh clone of `5797f58` passed (exit 0, 21 min, load about 2.5; 713 web tests, 23 e2e tests; nothing skipped) |

## Completion by priority

| Tier | Item | State |
|---|---|---|
| P0 | core protocol, simulator, invariants, CLI | done |
| P0 | mutation suite | done: 17 mutations, 16 detected in 20 of 20 searches, M01 undetected and explained (ADR 0017) |
| P0 | recorder UI on WASM | done |
| P1 | PostgreSQL storage, with fencing across recovery | done |
| P1 | sandbox API and UI | done |
| P1 | native and WASM parity | done |
| P1 | CI, deploy configuration, end-to-end tests | done; CI and deploy files are not exercised here (no remote, no Docker) |
| P2 | browser worker pool | done |
| P2 | Lighthouse | done in iteration 1: budget 95 met (median 100 at `11a8ebf`), CI job |
| P2 | scheduled long simulation | `.github/workflows/nightly.yml` runs scripts/soak.sh; not run here (no remote) |

## Evidence

| What | Result | Command |
|---|---|---|
| Soak, unmutated production build | 1,000,000 seeds, no violation; 29,283,764,055 events, 26,737,198 virtual seconds; 5 h 38 min wall time on 6 workers at nice 19, including about 1 h stopped for browser measurements, beside unrelated jobs (web/src/gen/soak.json). The phase 3 soak at `ad8d5f2` (before status push and group commit) gave 37,923,021,424 events in 1 h 21 min | `switchyard-sim search --count 1000000 --start 100000000001 --profile swarm --json` (built without tags, commit `74c48af`; no simulator change since) |
| Smoke search, production build | 12,388 seeds in 60 s, no violation | `make smoke` |
| Mutation table | 16 of 17 detected in 20 of 20 searches; M01 0 of 20 (at `a9cd57e`, the final code) | `make mutation-table`, docs/MUTATIONS.md |
| Simulator-found bug | late writes after recovery; fixed (ADR 0015) | docs/FOUND_BUGS.md |
| Native and WASM parity | identical state hash, trace SHA-256, violating seed | `make wasm-parity` |
| Storage parity | WAL, memstore, pgstore identical under crash-before-commit faults | `make pg-parity` |
| Golden runs | event counts, trace SHA-256 and state hashes pinned | `go test -tags mutation ./cmd/internal/world -run TestGolden` |

## Measured numbers

From `make bench` at commit `ad8d5f2` (docs/BENCHMARKS.md) unless stated.

| What | Value | Command |
|---|---|---|
| Simulator, real actors, swarm | 220.6 seeds/s, 6.44M events/s on 6 workers | `make bench` |
| Simulator event loop, fake actors | 3,569,423 events/s, 0 allocs/op | `make bench` (`BenchmarkEventLoop`) |
| API load, concurrency 1 / 16 / 64 | 31.9 / 279.6 / 805.3 payments/s; p50 30.3 / 57.3 / 78.6 ms; p99 48.5 / 74.3 / 116.9 ms (median of 5 runs) | `make bench` |
| Database round trips per payment | 12.2 | `make bench` (TCP proxy count) |
| Retry storm, 400 payments | 1,680 duplicate debits with a new key per request, 0 with one key per payment | `make bench` |
| pgstore Update latency, fsync on | about 4.4 ms/op | `./scripts/with-postgres.sh go test -tags pg -run '^$' -bench Update -benchtime 3000x ./internal/pgstore/` |
| Web initial JavaScript | 151.1 KB gzip (budget 180 KB) | `cd web && npm run build && npm run size` |
| WASM module | 746.4 KB brotli (budget 1.5 MB) | `make wasm && cd web && npm run build && npm run size` |
| Time to first playing frame | 424 ms, median of 3 cold loads (WASM ready at 1,295 ms; it compiles in a worker after the first frame) | `make e2e` (web/e2e/report.json) |
| Browser hunt throughput, M09, calm | 83.1 seeds/s on 4 workers | `make e2e` |
| Timeline frame cost, 106,459 events | 1.87 ms mean, 2.4 ms p95 | `make e2e` (`?bench=timeline`) |

Bench rows: `make full` in a fresh clone of `5797f58` (docs/BENCHMARKS.md).
The last four rows: `make e2e` at `11a8ebf`, written to web/e2e/report.json.

### API load varies between runs on this machine

On WSL2 the p99 at concurrency 16 ranged from 138.6 ms to 834.7 ms across
`make bench` runs of nearly identical code. To rule out a regression from
the security and fencing pass, the server and load client were built at
`a34ff89` (end of the performance pass) and at current main and run
alternately, four runs of 10 s at concurrency 16:

```sh
./scripts/with-postgres.sh switchyard-load -server switchyard-server -duration 10s -concurrency 16
```

p99 old 275.6 and 276.4 ms, new 284.0 and 158.5 ms: no regression, and a
spread larger than the difference. The committed docs/BENCHMARKS.md is one
run; treat its latencies as indicative within that spread.

### Missed target: API latency

The build brief asks for p99 at most 50 ms at concurrency 16. Not met:
205.2 ms in the committed run (138.6 ms in the best run).

The performance pass found the serialisation point: the read-model projector
wrote each observation in its own fsync'd transaction (about 5 ms, nine
observations per payment), capping the server near 40 payments/s. It now
writes everything queued in one batch; throughput at concurrency 16 went from
40.1 to between 106 and 164 payments/s, and round trips per payment from 39.1
to 28.1.

Why 50 ms is still out of reach: the happy path is seven durable commits in
sequence (about 4.4 ms each), and the PSP learns the outcome only at its next
Status poll, whose first poll fires 50 to 100 ms after Pay (ADR 0006). Polling
sooner helped at concurrency 16 but raised p99 at 64 to 1112 ms, so it was
not adopted. Reaching 50 ms needs the switch to report terminal status to the
PSP (a protocol change) or storage with faster durable commits.

### Server targets (replace the 50 ms target above)

The 50 ms p99 target is retired; the section above is its history. The
targets now are, all checked by `make bench` in docs/BENCHMARKS.md:

- switch terminal commit to HTTP response at most 5 ms at p50;
- p50 at concurrency 1 at most the commit floor plus 10 ms (commit floor:
  sequential durable commits on the happy path times the median actor
  commit, measured in the same run);
- p99 at concurrency 16 at most 100 ms;
- database round trips per payment at most 16 (28.1 before this work).

First pass (before the push, commit `cbf4d4f`): only the round-trip target
was met (14.4). At concurrency 1 the PSP learned the outcome by polling, so
terminal-to-response was 29.8 ms at p50; at concurrency 16 the switch's
queue and commit dominated.

Second pass (after the push, ADR 0016). With the push, the PSP no longer
waits for a poll: terminal-to-response was the PSP's commit of the
notification followed by the API's stored response and read-model write,
two durable commits (10.1 ms at p50 in a short run). Changes:

- The response is built once the switch's terminal transition is observed
  (`runtime.Trail.Settled`). The stored response and the read model are
  written while the PSP commits the same status, and the response still
  leaves only after the PSP holds it (`psp-confirm` stage).
- The read model takes the outcome from the switch's terminal transition,
  in the same write, so the PSP's later transition leaves no extra write.
- The payment row is written while the payment runs, not before it.
- The commit floor now counts 10 sequential commits (9 actor, 1 API), down
  from 11.

Interleaved runs of the old and new binaries at concurrency 1, load about
5 (`switchyard-load -duration 3s -runs 3 -concurrency 1,16 -warmup 1s`):
terminal-to-response p50 11.3 and 12.3 ms before, 7.6 and 8.1 ms after.
A larger API pool (`pool_max_conns=16`) gave no difference beyond the
noise at concurrency 16 and was not adopted. No runtime change was made:
an actor's next commit cannot overlap its previous one, because both write
the same journal sequence and keys and must land in order, and the actor
loop already starts the next drain as soon as a commit returns.

Target table, `make bench` at commit `ec166ae` (docs/BENCHMARKS.md). The
machine was not quiet: other jobs kept the one-minute load above 8 for 90
minutes of waiting, and the run started at load 15.6, so commits took
6.7 ms at p50 instead of about 4 ms.

| Target | Limit | Measured | Verdict | Reason |
|---|---|---|---|---|
| Switch terminal commit to response, p50, concurrency 1 | 5 ms | 10.0 ms | not met | one PSP commit (`psp-confirm` 9.3 ms) remains on the path; under this load one commit alone exceeds 5 ms. 4.8 ms in a short run at load about 5 |
| p50 at concurrency 1 | floor + 10 ms = 76.7 ms | 74.8 ms | met | |
| p99 at concurrency 16 | 100 ms | 307.3 ms | not met | the switch's queue (32.3 ms p50) and commits (75.9 ms p50 over 4 commits) dominate; 93.7 ms in a short run at load about 3 before this pass |
| Database round trips per payment | 16 | 14.4 | met | |

Final run, `make full` in a fresh clone of `5797f58` (docs/BENCHMARKS.md),
load about 2.5: all four targets met.

| Target | Limit | Measured | Verdict |
|---|---|---|---|
| Switch terminal commit to response, p50, concurrency 1 | 5 ms | 4.3 ms | met |
| p50 at concurrency 1 | floor + 10 ms = 38.8 ms | 30.3 ms | met |
| p99 at concurrency 16 | 100 ms | 74.3 ms | met |
| Database round trips per payment | 16 | 12.2 | met |

The same gate on `84c67db` (no server change since, except the steady clock
for transition stamps) a few hours earlier at load 2 to 3 measured 7.7 ms,
51.4 ms, 155.0 ms and 12.2: two targets missed. The median durable actor
commit was 4.8 ms there and 2.9 ms here, so the margin depends on this
machine's disk at the time of the run; the targets are met with that
caveat, not by a wide margin.

What would help next, as protocol changes: the switch could report
COMPLETED to the PSP right after the CREDIT_POSTED commit, since that state
can only end COMPLETED, and send DebitCommit as cleanup. That removes the
bank's commit and the switch's terminal commit from the path, two of nine
actor commits, about 8 to 10 ms at concurrency 1 and more at 16, where
each also waits in a queue; I5 would need to accept COMPLETED at
CREDIT_POSTED.

## Review fixes (phase 3)

Four independent read-only reviews (protocol, simulation evidence, security,
docs and web) reported 47 findings. Fixed:

- Protocol: late writes after recovery (high; fenced in the simulator and in
  pgstore by a per-node generation, ADR 0015); I7 counted any funding posting
  as issued money; conflicting OpenAccount repeats were answered OPENED;
  txn 0 could be stored; stale deadlines were not traced; I9 accepted a
  FAILED payment that had reserved.
- Simulation evidence: runs ended with messages in flight (now drained
  before the audit); M01 bundled two bugs (now split: M01 and M12); no
  mutation exercised I9 (M11); the mutation table could not fail (now
  `--min-detected`); account opening and tenants never ran (workload and I10);
  no recovered-versus-live check; no golden hashes; partitions did not drop
  messages in flight; detlint scope; smoke used the mutation build.
- Security: client address behind a proxy (`SWITCHYARD_TRUSTED_PROXY_HOPS`,
  IPv6 by /64, LRU eviction); scenario registry leak; `/readyz` cost; JSON
  errors exposed Go types; sandbox creation orphaned accounts; idempotency
  lock shorter than the handler; audit without a snapshot; `sslmode`
  `verify-full`; separate migration role (deploy/app-role.sql); failed-auth
  limiter; threat model corrected.
- Docs and web: scenario descriptions, measured invariants in the bug
  gallery, contrast, live regions, sandbox wake-up retries, stale docs, the
  commit-msg hook is now tracked (`make hooks`).

## Known issues

- Server targets: all four met in the final run, two missed in a run hours
  earlier on the same code at similar load (durable commits 4.8 ms against
  2.9 ms); see Server targets above and docs/BENCHMARKS.md.
- Design review 12 (the last round) left 11 medium findings open, none
  high: the in-flight Credit leaves the right edge at 1366 px with only an
  event count, unnamed; an outage's band and its break notes give different
  durations in the same wording; the freeze-frame draws no outage although
  its card cites one; arrows crossing a lane they do not touch break for
  15 to 30 px at its centre line; on a phone the clean payment's first
  screen has an unlabelled reply not counted in a note; freeze-frame chain
  arrows fall into "+N unlabelled" while thin rows are empty; the
  inspector's "More below" hint covers "Show the other 5 accounts" at
  1366 px; folded lost retries read "Credit ×3" without "(lost)" on a
  phone; the ordered step list is in the Transaction tab on desktop, not
  under the caption; M01's row and detail disagree in wording; the
  gallery's chip key reads like a result. Its 13 lows: the phone story
  strip cuts the active chip at the left; phone tick labels 7 px apart;
  the freeze-frame's last break note differs across widths; a crowded
  freeze-frame note row at 1440 px; two state machine labels away from
  their edges; holes in the invariant grid and awkward key copy; the
  desktop evidence strip's styling and missing provenance; icon-only zoom
  buttons; all-traffic mode changes little at 1366 px; form label styles
  differ across views; sandbox time precision; "Send anyway" in the
  primary style; a widowed "conserved" on the phone's freeze card. The
  screenshots reviewed are those of `make e2e` at `11a8ebf`.
- M01 (bank skips inbox dedup alone) is not detected: the per-transaction
  state table refuses a second apply, so inbox dedup is redundant for safety
  as modelled. It stays in the table as measured and is the declared
  exception to `--min-detected`.
- Actor state (bank transactions, inbox, ledger accounts; PSP and switch
  records) is never pruned and is reloaded on every start; expired sandboxes
  remove only API rows. Retention is documented in docs/THREAT_MODEL.md and
  docs/DEPLOY.md.
- The sandbox read model is asynchronous: observations still queued when the
  process stops, or from a commit whose outcome is unknown, can be missing
  from it. The journal is the record of truth and `switchyard-server audit`
  verifies it.
- Render's `X-Forwarded-For` handling is assumed from its documentation and
  not observed; docs/DEPLOY.md says how to check it.
- `compose.yaml`, `deploy/Dockerfile`, CI workflows, and deploy configuration
  have not been exercised: no Docker, no remote.
- Commit subjects `cc07aa5`, `2220952` (73 characters) and `9232c98` (74)
  exceed the 72-character limit; they predate the tracked hook and `main` is
  never rewritten.
- Commit `6d0a93a` (mutation table regeneration) fails `make check`: two web
  tests counted 10 mutations. Fixed in the next commit, `9f87f29`.
- Commits `0337aa9` (I11) through `9c71d74` fail `make check-fast`:
  `TestReadCorpusErrors` used I11 as its unknown invariant. Fixed in
  `d65dd09`, which uses I12.
- Commit `fea359e` (mutation notes in the JSON) fails
  `go test -tags mutation ./cmd/switchyard-sim`: the committed table still
  had the old schema. Fixed in `e8bfe3f`, which regenerates it.
- Commit `1bbe565` fails `make check` (errcheck in a new test); fixed in
  `217ecfd`.
- Commit `e9425af` (timeline segments by content) is one large commit: its
  parts depend on each other, and split commits failed the web tests.
- Timeline labelling (design review 7, F4). The layout tests open every
  story at each of its events, and play it, in both traffic modes, at the
  canvas sizes the app lays out (890x302, 890x270, 964x374, 964x342, and
  338x318 on a phone; web/src/engine/timeline/canvasSizes.ts, which the
  e2e captures check), measuring text as Chromium draws it (7 px a
  character at 11 px). The clean payment, the timeout story, and the bug
  story meet F4's limits there. Two do not: the already-credited payment
  leaves one arrow unlabelled at some events on desktop (ReserveReply at
  event 12, one of the two CreditReply arrows at event 32), and the recovery
  payment leaves up to two at 1366 px (890 wide) at some events of its
  first burst (88 to 96 ms), drawn whole beside the crash. The tests hold
  these two at the counts reached and name them as exceptions.
- Story 4 at event 27 at 1366 px (design review 8, G2): DebitReserve and
  the PSP_SUBMITTED, CREDIT_POSTED and CREDIT_APPLIED chips are drawn, but
  INITIATED is named in the "+2 unlabelled" note with the switch's
  DEBIT_RESERVED: in a 50 px lane its dot has one free place, below it, and
  DebitReserve's label needs it. 1440 px draws both.
- The freeze-frame shows no state chips for chain steps 4 and 6 (design
  review 7, finding 6): at the measured sizes the chain's arrows and badges
  leave no free place beside those commits. At 1366 px the violation's
  label ("I3 atomicity broken") is named in a "+1 unlabelled" note; the
  diamond, step 7 and the card name it. The event table and the narration
  name every state.
- A delayed or lost message's label keeps its fault in its shorter forms
  ("CancelReply (delayed)"), but where none of those has room it is the
  name alone: the bug story's late Credit reads "Credit" at 890x270.
- On a phone the lane roles are six characters at most: the PSP's "payer
  PSP" reads "payer", as the bank paying does; the lane names tell them
  apart.
- Edge notes (design review 9, H1). Every arrow cut by the window's edge
  should carry a note naming the message, its peer and its time, and the
  narrated step's arrow should be labelled. Where neither the lanes nor
  the note row have room, the tests count the view as a miss, per story
  and size, and hold the counts reached (H1_MISSES in
  stories.layout.test.ts): on a phone (338 px) the timeout story misses at
  360 steps, the bug story at 154, already-credited at 28 and the clean
  payment at 4; at 1366 px the timeout story at 24 (24 on a first visit),
  already-credited at 16 (16), the bug story at 12; at 1440 px the timeout
  story at 12 and already-credited at 4 (design review 11 lowered these).
  The note row of a phone holds about two whole notes.
- Phone steps (design review 9, H6). The clean payment meets the limit of
  three unlabelled, with the narrated and next arrows and the playhead's
  chip drawn, at every step. The others do not at every step: the timeout
  story misses at 12 steps, the bug story at 12, already-credited at 9
  (H6_MISSES), for example the playhead's chip at already-credited event
  14 and bug event 108.
- Since labels keep to their arrows' spans (H2), the clean payment leaves
  up to two arrows unlabelled at 1366 px at its last steps, and a phone
  shows two of four state chips in the renderer's edge test.
- In a phone's freeze-frame the chain's arrows are labelled first, in
  causal order, so CreditCancel is always named (design review 10, J5);
  DebitVoid finds no room in the 126 px segment of its send, which it keeps
  to (H3), and is named in the "+1 unlabelled" note.
- Window placement (design review 10, J1). At a node's restart and the step
  after it, a busy payment's window reaches back over the outage to the
  commit before the crash, so the node-down band is in view at every
  restart, and on a phone the crash mark too. Placing every window so the
  step sits at 35% to 75% of the plot cut more of the payment's messages
  and raised the H1 misses by up to 270 views (timeout story, phone), so it
  is not done; the tests count the views opened with the step outside that
  range (J1_MISSES in stories.layout.test.ts): on a phone the timeout story
  72, the bug story 102, already-credited 88, recovery 40, clean 20; at
  1366 px timeout 110, already-credited 104, bug 124; at 1440 px timeout
  108, already-credited 108, bug 120. The bug story's bank is down for
  1.7 s of its retries, more than two plots of labels, so its restart
  shows the band without the crash mark (counted there too).
- Note row wording (design review 11, K5). Each kind of note has one
  wording, and a cut arrow's row note sits in the half of the row at its
  edge, else as "Credit →" with the whole note in its tooltip. Where a
  phone's row still has no room after the event counts shorten to "← 8",
  a break's note reads its span alone ("0.061 s", or "down" for an
  outage) and an unlabelled count "+2"; the tests allow those forms only
  there (for example the timeout story at event 62 and the bug story at
  event 152, 338 px).
- The others note reads "38 messages of 3 other payments", without
  "hidden": the other payments are drawn, faintly, behind the selected one.
- A colliding time-axis label is still slid beside its tick (design review
  11, finding 13): hiding it instead left phone views of the
  already-credited and bug stories with no tick label at all, and a
  freeze-frame stretch without a round time, both of which the layout
  tests require.
- The sandbox and API stamp transitions with a steady clock (wall time at
  start plus monotonic elapsed), so a wall-clock jump during a run no
  longer shows as a "+14211 s" step; times shown after a restart start
  from the new process's wall clock.
- The inspector grows past 32.75rem when a payment touches many accounts;
  the payer and payee rows stay first. A link from the freeze card to the
  inspector (design review 11, finding 17) is not added.
- Arrowheads (design review 10, J2): labels, chips and badges keep off an
  arrow's last 12 px. The recovery story at 1366 px keeps its limit of two
  unlabelled arrows at its last steps because a label may sit right of an
  end's dot.
- The freeze card fits a 1366x768 screen on a first visit; a longer
  explanation brings back its fade. The e2e test of the
  whole card fails if it does.
- Lighthouse and API latency are measured on a shared machine whose load
  (5 to 40 from unrelated jobs) moves both by more than the margins; each
  committed figure states the load it was measured at.

## Follow-ups

Ranked by what they would change.

1. Report COMPLETED to the PSP at the switch's CREDIT_POSTED commit and
   send DebitCommit as cleanup (I5 would accept COMPLETED at
   CREDIT_POSTED). Removes two of nine actor commits from the payment path,
   which would give the p99 and terminal-to-response targets a margin that
   does not depend on this machine's disk.
2. Measure `make bench` and Lighthouse on a dedicated, quiet machine. On this
   shared WSL2 host the p99 at concurrency 16 has ranged from 93.7 to 834.7
   ms and Lighthouse performance from 73 to 99 for the same code.
3. Prune settled actor state with a retention window, and simulate it.
4. Run the CI workflows and the nightly soak on a real remote.
5. Exercise the Docker image and compose file; confirm Render's forwarding
   headers in a deployment.
6. Golden traces across Go versions and platforms in CI, not only native
   versus WASM on one machine.
7. A mutation that only inbox dedup can catch, or remove the inbox (ADR
   0017 records M01 as equivalent under the current protocol).
8. Make the sandbox read model durable with the journal, so it cannot miss
   observations queued at a crash.
9. Take the first story decode off the main thread's load path, to give
   the Lighthouse budget margin on slow phones. The WASM compile already
   runs in the first simulator worker.
10. The 11 medium and 13 low findings of design review 12 (Known issues),
    and a review by a person who has not seen the product.

## Make targets

`make help` lists every target. `make check-fast` runs on every commit,
`make check` is the merge gate, `make full` the main-branch gate.

## detlint exceptions

| Location | Rule | Reason |
|---|---|---|
| `internal/core/ordered/ordered.go` | maprange | collects keys that are sorted before use |
