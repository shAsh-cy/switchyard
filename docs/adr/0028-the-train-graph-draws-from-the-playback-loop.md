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
- `timeline/renderer.test.ts`: a frame of the same scene draws nothing
  on the layer, measures and draws no text, copies the layer once and
  moves the same dot object along its arrow; reordered messages; payment
  numbers.
- `timeline/stories.layout.test.ts` and the end-to-end layout probes are
  unchanged, and every story and size misses as many views as before:
  the scene is drawn as before.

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
