# 0025 The yard moves only to show a change

Status: accepted; implemented in the web recorder
(`web/src/engine/yard/`, `web/src/engine/payment/pace.ts`,
`web/src/engine/playback/controller.ts`, `web/src/engine/url/runs.ts`,
`web/src/ui/recorder/`). Extends ADR 0022.

## Context

ADR 0022 drew a payment as traffic on a signalling panel, one still
picture per event. A still picture per event leaves the reader to spot
what changed: which car left, which blade swung, which lamp changed. The
bug story (M05, a cancel answered without a tombstone, caught by I3) is
the page's showpiece, and the difference between it and the same run
without the bug is one missing record at the payee bank, which a still
picture does not show. The bug story also took about 80 s to play at
normal speed, a first visit's patience many times over, and on a phone
the tall yard was 820 px high, so the steps of the payment started below
a full screen of picture.

## Decision

### Motion is a move from one frame to the next

`YardStage` draws a move from the frame on screen to the new one when
the playhead goes forward by one to four of the payment's frames
(`yard/motion.ts`). Each element moves only when the frames differ:

- a car runs its section, enters from its origin end, leaves into the
  station it reached, goes dark in place when lost, and turns back half
  a car's length at the buffer stop when a tombstone refuses it;
- the switch's points are thrown in the first 40% of a move that changes
  its route (the blade turns from the exit it lay on to the one the route
  takes), then the route lights from the state it leaves to the next, and
  the signal of the old state goes out as the new one lights;
- a section turns occupied (wider, in the caution colour) as a car
  enters it, and stays lit behind the car once it has crossed;
- a lamp crossfades to its new aspect when a station commits a state;
- the commit lock closes in the first 35% of the move, and cars from a
  committing station leave after it closes, because the protocol commits
  before it sends (docs/PROTOCOL.md); its word, "committed", is part of
  the frame's words, not of the move, in the tag's place or, at a bank
  whose tag labels the clamp, beside the lock (ADR 0022); so is the
  chip that counts the labels a frame has no room for, which appears and
  goes with the frame, without a fade;
- the clamp goes on at the buffer stop, closing across the sections:
  solid and locked while a tombstone stands; after a cancel answered
  without one its place stays empty, a dashed outline with an open lock
  (`StationAt.cancelledWithoutTombstone`, read from the trace), and the
  late Credit rolls through it into the bank and stays drawn across the
  empty place in the frames after; the empty place is drawn over the
  cars, so the car is seen passing it;
- a crashed station's plate goes dark and relights on recovery;
- the alarm takes the panel: its frame turns red, the alarm's lamp
  lights, and a veil dims everything (by 30% in the dark theme, 25% in
  the light, so each dimmed mark keeps 3:1) but the violation's link and
  cars, the banks with their signals and manifests, the open buffer stop
  and the weighbridge.

The move is eased (cubic in and out) and lasts 360 ms, or 80% of the
step's dwell while playing, so it ends before the next step begins. A
move shorter than 40 ms is not drawn. A seek, a step back, a jump of
more than four frames, and `prefers-reduced-motion: reduce` draw the new
frame at rest: the yard steps without travel. The move is 360 ms rather
than the interface's 150 to 250 ms (web/src/ui/DESIGN.md) because it
carries the data: a car needs time to be seen leaving one station and
reaching another.

### One frame loop

`TracePlaybackController` owns the recorder's one requestAnimationFrame
loop. `animate(step)` registers a step that runs on every frame after
the playhead advances and keeps the loop alive while it reports work
left; `wake()` restarts it after a pause, a step or a seek. The yard's
move is such a step. The fixed layer is drawn once per scene, size and
palette. During a move, a second layer is drawn once: a copy of the fixed
layer with what the move does not change (the target frame's words, and
the sections, signals and points that are the same in both frames). Per
frame the renderer copies that layer and draws only what moves or fades:
the sections, signals and points that change, the stations' plates
(their locks stand where sections start) and the deadlines' plates (on a
phone they stand where a bank's section leaves the switch), the alarm,
the cars and the empty clamps, from precomputed items with one reusable
pose, so a frame allocates nothing. A frame at rest is drawn once, over
the fixed layer, without the second. The picture is the one drawing
everything each frame gives: `renderer.test.ts` checks that both draw
the same calls in the same styles at every point of every move of every
story, and that the cached frame makes under half the calls; read back
in Chromium, every frame of every move of the five stories, wide and on
a phone, in both themes, is the same to the pixel. It is for the
Lighthouse budget on a phone (4x slower CPU).

Measured with `?bench=yard` (`web/e2e/yard.spec.ts`), 300 animation
frames of the bug story at 1366 x 768 in headless Chromium, a production
build, two runs each, before the move layer and after it:

| Frames | Before: mean ms | Before: p95 ms | After: mean ms | After: p95 ms |
| --- | --- | --- | --- | --- |
| at rest, in order | 1.28, 1.39 | 1.90, 2.20 | 1.19, 1.46 | 1.40, 2.00 |
| moving, 22 steps a move | 1.01, 1.13 | 1.40, 1.60 | 0.56, 0.85 | 1.20, 1.50 |
| scrubbing, far jumps | 1.20, 1.21 | 1.70, 1.70 | 1.17, 1.36 | 1.80, 1.90 |

Every kind ran at 60 fps in both. Measured in Playwright headless
Chromium on a shared WSL2 machine, so the samples are noisy; a move's
frames cost about half what they did, and frames at rest or scrubbing,
which draw a new picture each time, are unchanged. Every kind stays inside a
16.7 ms frame. Captured frames show the motion: a move of the points
draws the route part-lit with both lamps crossfading, and the next frame
is the settled one; under reduced motion the first frame after a step is
already the settled one, identical to the animated run's.

### Story pace

With a payment selected, play stops at the payment's story steps (the
caption events), not at every event. Each stop's dwell is weighted: a
new caption 1, a caption that repeats an earlier one but for its numbers
0.4, an outcome or a violation 2; the weights are scaled to a 15 s
budget for the whole story, leaving room under 20 s for loading the
run and for slow frames, and capped at 1.2 s a step
(`payment/pace.ts`). A frame reaches at most the next stop, so a late
frame delays the story rather than skipping a step: every step is drawn
and captioned. The bug story plays in under 20 s at normal speed. The speed control scales the pace.

A first visit plays its story at once, so the caught bug is on screen
within one click and 20 s. A later visit opens paused on the first step
of the story it opens: a returning reader has seen the stories play and
chooses where to start, and a yard that moves before anything is chosen
competes with the story strip. With reduced motion the first visit's
action goes straight to the violation, where the verdict stays up at that
event and every later one.

### One selection

The yard and the train graph share the recorder's selection
(`RecorderSession.select` and its `focus` store). A click on a car
selects the message it carries (its send); a click on a station selects
the station's latest event at or before the playhead.
The yard rings the car whose send or arrival is focused, or else the
station of the focused event, so a selection made in either view shows
in both.

### The same run without the bug

`requestOf(route)` (`url/runs.ts`) reads a run's seed, profile, bugs and
whole workload from a link; `withoutBugs(request)` is the same run with
every mutation off. The bug story's step list and its freeze-frame
offer "Same run without the bug" (the step list then offers the way
back); not the story strip, whose extra line would take height from the
timeline above the fold: the simulator runs the story's seed, fault
profile and workload with no mutation, and the link carries all of it.
Its trace shows what the bug removed: bank2 records CREDIT_CANCELLED
when the cancel arrives before the Credit, answers CANCELLED, and the
late Credit is answered DECLINED, reason TOMBSTONED; the switch ignores
that reply and no invariant is violated. In the bug's run bank2 answers
CANCELLED with no record, the late Credit is applied, and I3 fails. The
counterpart is not bundled: it needs the simulator, and the button is
disabled with the reason when the simulator failed to load.

### Layout

- **Desktop.** At 1366 x 768 and 1440 x 900 the yard, its caption and
  the transport are above the fold on a first and a later visit. The
  whole-run scrubber moved under the transport to make that room.
- **Phone.** Below 880 px the yard is compact: the spine links are one
  car long with their two car places either side of the track, notes
  stand beside the plates, manifests are as tall as the payment's ledger
  rows, the weighbridge stands under them and the points at the foot. It
  has no alarm plate and no phase plate: the alarm is its red frame and
  a lit lamp in the top corner, the violation's words are in the page's
  verdict, and the phase is in the text alternative. A bank's clamp label
  shares the row of its nameplate, in short ("no clamp", "clamp on"),
  the long form being in the text alternative and the key. It is 617 px
  high at 340 px wide, in an 11 px type with 13 px station names, so the
  first screen at 390 x 844 holds the story strip, the whole yard and
  the start of the step list; from 600 px wide a tall yard uses the
  desk's 12 px type, 706 px high at 806 px.
- **Phone order.** The story strip, the compact yard, the step list,
  then the caption row, the transport, the scrubber and the train graph;
  the first visit's note, the seed controls and the evidence board come
  after the yard's card, so a first screen at 390 x 844 holds the story
  strip, the whole yard and the start of its steps.
  The step list is a phone's navigation: tapping a step moves the yard
  to it, and the current step is marked in the list, so the picture and
  the list of steps read together without scrolling past controls. The
  list scrolls in a box of its own and keeps the current step in view by
  scrolling only that box: the page itself never scrolls during playback,
  which would carry the yard off the screen. The
  caption row and the transport follow because on a phone they repeat
  what the list does (the current step, the next step) for one-handed
  stepping. The caption is not a live region: the recorder's session
  says a step when playback pauses on it or the reader steps to it
  (ADR 0029).

## Tests

- `yard/motion.test.ts`: easing, the lock's share, departure after the
  lock, and each car pose (move, enter, leave, refuse, lose).
- `yard/renderer.test.ts`: moves between the frames of every story, the
  stage's move from the frame loop, rest under reduced motion, on a seek
  back and on a long jump, chained moves, and selection both ways.
- `yard/showpiece.test.ts`: in the bug story, read from its fixture, the
  cancel reply comes between the late Credit's send and its arrival, the
  clamp is open and never locked, and the alarm isolates one link.
- `payment/model.test.ts` and `playback/controller.test.ts`: the pace's
  stops are the story's steps, within the budget; play dwells per stop.
- `url/runs.test.ts`: a link's run, workload and its counterpart.
- `e2e/yard.spec.ts`: frame costs; the fold at 1366 and 1440; the phone
  order; the bug story in under 20 s with every step's caption; the run
  without the bug shows the tombstone and the refused Credit.

## Alternatives rejected

- **Time-proportional motion.** Moving cars by virtual time makes the
  interesting steps (a cancel overtaking a Credit) as short as the
  network's delays, and idle stretches long. Moves keyed to steps show
  each change at the same size.
- **Bundling the counterpart trace.** It would work without the
  simulator but add a fixture that only restates the simulator's output;
  running it shows the claim is reproducible from the seed.
- **The caption under the yard on a phone.** It pushes the step list,
  the phone's navigation, a screen further down while repeating the
  marked step's text.

## Costs

- A move is drawn only for small forward steps, so dragging the scrubber
  shows frames, not travel.
- The phone shows the current step twice (marked in the list and in the
  caption row), a line of repetition for one-handed stepping.
