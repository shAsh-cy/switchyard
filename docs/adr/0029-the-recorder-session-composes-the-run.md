# 0029 The recorder's session composes the run

Status: accepted; implemented in the web recorder
(`web/src/engine/session/`, `web/src/engine/url/routeSync.ts`,
`web/src/engine/payment/`, `web/src/engine/state/inspection.ts`,
`web/src/ui/recorder/`, `web/src/main.tsx`). Extends ADRs 0022 and 0025.

## Context

ADR 0022 gave every view of a payment one model, and ADR 0025 made the
yard move from the controller's frame loop. The recorder's page still
did the rest of the work: `RecorderView` built the payment models, the
yard stage, and the departure boards in component state, kept the
address bar in step with the playhead in an effect, put the
freeze-frame up in another, and wrote the announcer in a third. The
narration re-derived the payment's facts, its message trips, and its
deadlines beside the model, and chose the environment events it told
on its own, so a step could have no frame of the yard to show. The
ledger and the invariants were read from a replayed state by each tab
and again by the freeze card. Several panes were wrapped in `memo` and
fed deferred values that nobody had measured.

## Decision

### The session composes the run

`RecorderSession.show` builds everything a run's views read, with the
run: the payment models, the pace, the yard stage, and the departure
boards (`LoadedRun.models`, `yard`, `boards`). Its stores hold what
the page used to derive in effects:

- `lanes`: the train graph's lanes for the selected payment, with or
  without every other payment's traffic (`setAllTraffic`).
- `frozen`: the freeze-frame, its numbered steps and their range, and
  the ledger at the violation, put up when playback stops on one and
  taken down when it plays again.
- `inspection(seq, txn)`: the ledger, the weighbridge, and the
  invariants after an event (`state/inspection.ts`), read once and
  kept for the last few events asked.

The session also writes the announcer. The caption is no longer a live
region: a step is said when playback pauses on it or the reader steps
to it, and a violation when the freeze-frame goes up, so autoplay does
not talk over itself.

### The route follows the run, and the run follows the route

`RouteSync` (`url/routeSync.ts`), composed in `main.tsx`, opens the
route's run at start (or the first story without one), opens another
run when the route names one (back, forward, a pasted link), and writes
the paused playhead and payment into the address bar. A view that
starts a run loads it and pushes its route; the sync finds it already
on its way. `recorderRoute` in `url/runs.ts` is the one way to spell a
run's route, for the address bar and the share link alike.

### One payment's story, told from its model's parts

Captions are told in `payment/captions.ts` from the parts the model
builds: its facts, trips, cars, and deadlines. `environmentOf` in
`payment/facts.ts` chooses what happens to the payment's stations
while it is open (crashes, restarts, clock jumps, and partitions of
the links it used) for the captions and the yard's frames alike, so
every step has a frame. The stations come from the payment's facts,
not the train graph's lanes, and the payment's ledger rows from
`payment/ledger.ts`.

### Views, not memoised views

The panes under the timeline render with the playhead. `memo`,
`useCallback`, and `useDeferredValue` were removed from the recorder's
page; the rule in `CONTRIBUTING.md` stands, and one comes back only
with a committed measurement.

### The bench draws the protocol's trace

The timeline benchmark (`src/bench/`) records its 100,000-event trace
with the simulator in a worker, rather than from the scripted payments
used by the tests. The scripts stay test fixtures, and a test checks
that every send, transition, posting, and timer they write is one the
simulator records in the bundled stories.

## Consequences

- A view of the recorder reads stores and calls the session; none of
  them derives state in an effect.
- The inspector's payment ledger is the payment's frame (`frame.ledger`),
  so it shows the same balances as the yard.
- A screen reader hears the step on a pause or a step and the violation
  when the run stops, not every caption while it plays.
- The benchmark needs `sim.wasm` in the build (`make wasm`).

## Tests

- `session/recorderSession.test.ts`: the composed run, lanes with and
  without all traffic, the announcements, the freeze-frame, and the kept
  inspections.
- `url/routeSync.test.ts`: a link, the fallback, the address bar on a
  pause, back and forward, and other views.
- `payment/captions.test.ts`: every story's captions, each with a frame.
- `state/inspection.test.ts`, `session/stories.test.ts`,
  `fixtures/stories.test.ts` (the scripts against the recorded traces).
