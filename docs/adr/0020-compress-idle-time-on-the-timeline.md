# 0020 The timeline compresses idle time into axis breaks

Status: accepted; implemented in the web recorder
(`web/src/engine/timeline/warp.ts`, `fit.ts`, `labels.ts`, `renderer.ts`).
Replaces a linear time axis for the recorder's timeline.

## Context

The recorder draws a payment as a sequence diagram whose horizontal axis
is virtual time. A payment's events come in bursts a few milliseconds long
separated by seconds of nothing: the clean story sends its messages in
50 ms and then waits about 2 s for its deadline timers, and the caught bug
spends 2.6 s between its first send and the violation, most of it idle. On
one linear axis that fits the whole payment, each burst is a few pixels
wide and its labels cannot be read; on one that keeps the bursts readable,
most of the payment is off screen.

## Decision

The axis is linear in segments, and long idle gaps become breaks of a
fixed width on screen.

- **Breaks.** Gaps are taken longest first. A gap becomes a break when it
  is long compared with the payment's other gaps and drawing it linearly
  would take more room than a break. A break never holds an event of the
  selected payment, the playhead's event, or a node-down or partition
  period of the payment's nodes, so a crash is always drawn. Breaks keep a
  minimum distance from each other.
- **Segment widths follow content.** Each segment between breaks gets
  width in proportion to the labelled events it holds, and at least room
  for its widest label. Time stays linear inside a segment, and outside
  the fitted extent the axis runs at real time, so panning past the
  payment shows real time.
- **One mapping.** The viewport is linear in axis time (`TimeWarp.u`);
  virtual time maps to and from axis time exactly, so zoom, pan,
  hit-testing, the playhead and its badge all use one mapping.
- **Messages across a break** are one arrow, solid in the segments and
  dashed across the break, labelled once near the sender with how long the
  message was in flight ("Credit, delayed 1.02 s").
- **Notes say what the axis leaves out, in plain words.** A break's note
  says how much time it cuts and what happened in it: "0.079 s idle",
  "3.0 s, 4 timers fired", "switch down, 0.027 s cut". A node-down band
  gives the whole outage ("switch down for 0.036 s"), so a band and a
  break over the same outage never disagree. Labels that find no room are
  counted ("2 labels hidden, zoom in"); events beyond the window's edges
  are counted ("← 66 earlier events, from 0.052 s"). Every note has a
  tooltip that names what it stands for.
- **Busy payments open on a window.** A payment of more than 40 events
  opens on a window around the playhead when its labels need more room
  than the plot gives. An arrow cut by the window's edge ends in a note
  naming the message, its peer and its time.
- **The freeze-frame** uses the same axis over the causal chain of a
  violation, with every gap between chain steps eligible for a break, so
  its numbered steps spread across the plot.
- **Phones.** Under 600 px the ordered step list is the main view of a
  payment, and the canvas is a compact overview that draws every shape but
  labels only the narrated step's arrow and state.

## Layout tests

`web/src/engine/timeline/stories.layout.test.ts` draws every bundled story
at every event and playback step, in both traffic modes, at the canvas
sizes the app lays out (`canvasSizes.ts`, which the end-to-end captures
check), and checks the shapes the renderer actually drew: no label
overlaps another label, chip, badge or foreign arrow; labels stay near
their own arrow and inside its segment; step badges keep clear of each
other and of the violation's marker; the ruler keeps round, unrepeated
ticks. On desktop a few views of the busiest stories cannot label every
arrow or place every edge note; the tests count those views per story and
size, and the counts may only fall. On a phone the tests check that the
narrated arrow and state are labelled at every step.

## Alternatives rejected

A logarithmic or fisheye axis distorts every interval, so no two message
durations can be compared by eye, and still places the events of one
burst on adjacent pixels. Breaks keep each stretch linear and say exactly
how much time they leave out.

## Costs

- The distance between two events on either side of a break is not
  proportional to time; the break's note gives the time it cuts.
- Fitting chooses breaks and widths, once per fit, not per frame.
- The layout code is large (`renderer.ts`), because a time-proportional
  diagram in a small canvas cannot always label every arrow, and every
  fallback has to stay readable.
