# 0028 The train graph draws from the playback loop

Status: accepted; implemented in the web recorder
(`web/src/engine/timeline/view.ts`, `renderer.ts`, `web/src/ui/recorder/Timeline.tsx`).
Extends ADR 0020 and ADR 0025.

## Context

ADR 0025 made the playback controller's frame loop the recorder's only
one, and the yard draws from it. The train graph did not: its component
asked for its own animation frame for every change and held its window,
fits, gestures and drawing in one effect of about 340 lines, with the
props it needed copied into refs. It drew only when the current event
changed, so a message in flight sat still at the playhead's line for the
whole dwell of a story step, although the controller reports a
fractional position for exactly that motion. The legend under the graph
ran the fits again, at a width read from the window, to learn whether
the axis had breaks, and so disagreed with the graph in a freeze-frame
and on a busy payment's window.

## Decision

### One engine, drawn from the controller's loop

`TimelineView` is an engine class, built once per run by the recorder,
with the recorder's stores (focus, chain, zoom, theme, all traffic, the
"Fit the payment" requests, the visible range) and `select`, the
recorder's shared selection. It owns the viewport, the fits, the
follow rules of ADR 0020, the wheel, drag and pinch gestures, and the
view it draws. `Timeline.tsx` creates the canvas renderer, attaches it,
passes the canvas's size and pointer input, and hands over what the
recorder shows (`show`: lanes, freeze-frame steps, story steps, the
range to fit, motion).

Like `YardStage`, the view registers a step with
`PlaybackController.animate`. A change marks it dirty and wakes the
loop; the next frame draws once, however many changes came in between.
The step asks for no frame of its own: the controller runs its loop
while it plays, and a change wakes it again.

### Drawn only on screen, and first when the page is idle

The graph draws only while its canvas is on screen or within half a
screen of it (an `IntersectionObserver` in `Timeline.tsx`), and its
first draw waits for the page's first idle moment
(`requestIdleCallback`, at most 1 s, `setTimeout` where it is missing)
unless the reader presses or scrolls the wheel on it first. While it
may not draw (`TimelineView.setShown`), the loop's step leaves the view
dirty and a new size's fit waits, so the first frame on screen draws
the current event, fitted, at once. The renderer, most of the graph's
code, loads on demand beside the first paint. On a phone at 4x CPU the
first draw was a long task of about 160 ms just after the first paint,
and the autoplay of a first visit redrew the graph below the fold on
every step.

### The scene and the moving messages

The renderer draws everything but the messages in flight (lanes, bands,
grid, playhead, arrows, glyphs, labels, ruler) onto one off-screen
layer, keyed by a copy of the parts of the view the scene depends on.
The playhead stays on its event's own time, as ADR 0020 has it. While
playing, the view passes the controller's fractional position, and a
message in flight is drawn where its arrow is at the time between the
events either side of that position, so it moves from its send towards
its delivery during the step's dwell. A frame of the same scene copies
the layer and draws those dots from reused objects: no layout, no text,
no allocation. Frames are drawn between events only while a message is
in flight; under `prefers-reduced-motion: reduce` none move.

### The window on load and on each step

The view opens on the selected payment's fit (ADR 0020), and the
playhead is always in it.

- **The playhead outside the payment.** A playhead before the
  payment's first event or after its last (the opening of a story, a
  stale deadline ignored after the payment ended, another payment's
  event) is kept in view by the fit, not by panning away from the
  payment. The payment's own fit is tried first, and kept when it shows
  the playhead on its fitted extent: among the payment's events, or
  after them in the room kept for their labels. Before the extent the
  axis runs at real time, not at the scale of its first segment, so a
  playhead there (0 s at the opening of the clean story, 0.04 s before
  its first event) stood among the ruler's ticks at a time they do not
  read. Otherwise (`playheadFit`, `fit.ts`) the payment is
  fitted again with the playhead's time as one more anchor of the axis,
  so the idle time between goes into a break, the payment keeps its
  room from the left edge of the plot, and the playhead stands just
  across the break. Panning alone would have shown the playhead over an
  empty plot, with the payment off screen.
- **Each step.** A step whose playhead is out of view fits again as
  above, and so does a step that brings the playhead back among the
  payment's events after a fit made out to it, so the payment fills the
  plot again.
- **A window that would leave the left empty.** A busy payment's window
  (ADR 0020) whose events, timers aside, fall at one instant (the
  violation, a payment's last timer) would stand that instant in the
  middle of the plot; one that opens on a stale deadline ignored a few
  milliseconds before its first other event leaves that stretch empty,
  too short against the window's other gaps to become a break. Either
  takes in the burst before it, as far as the label room allows
  (`filledFrom`, `fit.ts`), so the idle time between goes into a break
  and the payment fills the plot from the left edge. The one exception
  keeps the window as chosen: when the payment goes on past both of its
  ends and the window stands the playhead's step between 35% and 75% of
  the plot, where the layout tests hold a step opened inside a payment,
  and the window reached back does not.
- **By hand.** The code did not tell a window moved by hand from a
  fitted one; it does now. A wheel, a drag, a pinch or the zoom buttons
  mark the window as set by hand, and a step then keeps its zoom and
  only pans to keep the playhead in view, following the playhead itself
  rather than the payment's events. Fitting it again on every step would
  undo the reader's zoom at the next event. A new payment, "Fit the
  payment", a freeze-frame, a new width, and the existing refits (the
  playhead in a break, a busy payment's next window) fit again and end
  the hand-set window.

### The axis is published, not recomputed

The view publishes `layout` (whether the axis has breaks, whether a
node-down or partition period falls within the payment, the plot's
width) after each fit and resize. The legend reads it.

### One word, one text, one formatter

- A held message delivered after one sent later on its link is
  "reordered" on the graph and the departure board, as the payment's
  model keeps it apart from "delayed" (`Car.reordered`); it keeps the
  delayed glyph, as both are held on the network.
- `messageText` (`payment/traffic.ts`) writes a message's name, outcome
  and reason, with the full and short forms the graph labels it with.
  The renderer, the departure board and the fits use it; the fits size
  segments by the names and chip texts the graph draws.
- `formatTimeIn` and `timeUnit` (`model/units.ts`) write every virtual
  time, the axis's labels included.

## Measurements

A scene is drawn as before, so the frame budgets of ADR 0020 still apply
to every new event. Measured on a shared WSL2 machine at a load average
of 20 to 37, so single samples are noisy; each pair ran back to back,
the build of `main` before this change first, and the table gives the
median of the pairs.

| Measure | Before | After |
| --- | --- | --- |
| `?bench=timeline`, 300 frames, headless Chromium, mean ms (3 pairs) | 7.04 | 3.77 |
| `?bench=timeline`, p95 ms (3 pairs) | 16.5 | 10.6 |
| 100,000-event unit test (`renderer.test.ts`), near, ms a frame (4 pairs) | 2.63 | 2.09 |
| 100,000-event unit test, far, ms a frame (4 pairs) | 9.91 | 6.38 |

The gain comes from the draw of a scene allocating less: text widths
looked up without building a key, the other traffic sorted by payment
number rather than by a BigInt per message, and the label places keyed
by hashes rather than by a joined string. A frame between two events
draws no scene at all; it is not timed here, and its test checks that
it lays nothing out and allocates nothing.

## Tests

- `timeline/view.test.ts`: one draw per change from the controller's
  loop and no frame asked for without one; messages moving between
  events from one view object and one scene; reduced motion; click,
  drag, pinch and wheel; hover tooltips; freeze-frame, payment and whole
  fits and the published axis; resize and fonts; a renderer attached
  again; detaching.
- `timeline/fit.test.ts`: the payment's own fit while the playhead is
  among its events or close before them; a window that takes in the
  burst before a stale deadline or a lone instant, and no story step
  whose plot is empty on the left; a fit out to a playhead after
  the last event or long before the first, on a desktop and a phone,
  with the payment from the left edge; every story step of every story
  in view.
- `timeline/view.test.ts` also: a playhead past the payment fits out to
  it and back; a window zoomed or dragged by hand keeps its zoom on each
  step with the playhead in view, until "Fit the payment".
- `timeline/view.test.ts`: a hidden view draws nothing while the
  playhead moves on, and draws the current event in view on the first
  frame after it is shown. The end-to-end layout probe (`e2e/screens.ts`)
  brings the graph into view and waits for an idle moment before it
  reads what was drawn.
- `e2e/timeline.spec.ts`: the playhead's line is on the canvas, with no
  edge note for it, at the clean story's opening and last step, the
  caught bug's opening, and another payment of that run at the
  violation, at 1366 and 390 px.
- `timeline/renderer.test.ts`: a frame of the same scene draws nothing
  on the layer, measures and draws no text, copies the layer once and
  moves the same dot object along its arrow; reordered messages; payment
  numbers.
- `timeline/stories.layout.test.ts` and the end-to-end layout probes are
  unchanged, and every story and size misses as many views as before:
  the scene is drawn as before.

Drawing on screen only, after idle, measured with `npm run build` and
`vite preview`, the home page loaded fresh at 412x823 with CDP CPU
throttling at 4x, long tasks from a `PerformanceObserver` over 5 s,
medians of 4 loads, two rounds alternating the builds, at a load
average of 8 to 13:

| Measure | Before | After |
| --- | --- | --- |
| Long tasks after first paint, total ms (rounds 1, 2) | 2081, 1826 | 1282, 1304 |
| Longest task after first paint, ms (rounds 1, 2) | 333, 296 | 203, 233 |
| Initial JavaScript, KB gzip (`npm run size`) | 180.1 | 155.6 |

## Alternatives rejected

- **Moving the playhead line with the fractional position.** The
  playhead would read times between events, and its label and the ruler
  would change on every frame; ADR 0020 keeps one time per event.
- **Keeping a frame loop in the component.** Two loops can draw the same
  change in different frames, and the component held the state the
  rules say belongs to an engine.

## Costs

- A scene is drawn into the layer and then copied, one copy more per
  event than drawing straight onto the canvas.
- While a message is in flight during playback the graph is copied on
  every frame.

## Amendments

- **The 100,000-event unit test asserts work, not time.** It failed
  `make full` on a loaded machine at 21 ms a frame, though nothing it
  guards had changed. It now asserts, for the near and far views, that
  a frame visits only the window's events and makes a bounded number
  of canvas calls (at most 600 and 6,000 events in the window, 250 and
  2,300 drawn, 1,800 and 13,000 calls; measured 440 and 4,249, 159 and
  1,504, 1,187 and 8,707), which is what culling keeps. It still logs
  the milliseconds; frame-time budgets belong to the benchmark job.
- **A label's lane is read against the lanes drawn.** A payment within
  one bank has three lanes of its own, and with all traffic the graph
  adds one for each other bank. The layout tests read the lane a label,
  a fault glyph or an arrow's end lies in by the payment's three lanes,
  not the four drawn, so a label in its own lane read as one in another
  and most one-bank runs failed the rule that a message's label lies in
  its own lanes. The tests now read lanes as drawn; the renderer was
  right.
- **No text overlaps other text, in any run.** The label passes place
  through one placer and keep apart on the bundled stories, but nothing
  held that for every run. A last pass (`withoutOverlaps`, `labels.ts`)
  now keeps the texts in the lanes in order of priority and leaves out
  each that overlaps one kept: the labels of the narrated step's arrow
  and of the messages in flight, the notes at arrows' ends cut by the
  window's edge, band names, the violation and the state chips, timer
  labels, then the other arrows' labels. What it leaves out is counted
  in the "N labels hidden" notes, and an arrow's label left out counts
  as an arrow unlabelled. The notes under the lanes, which have their
  own row and placer, pass through it again with the rest; the ruler
  and the lane names have regions of their own. `stories.layout.test.ts`
  checks every text drawn on the canvas, the ruler's, the lane names
  and the playhead's time included, in every view a reader reaches
  ("draws no overlapping text in any view a reader reaches").
