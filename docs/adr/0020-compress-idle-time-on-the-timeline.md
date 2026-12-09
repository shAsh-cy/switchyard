# 0020 The timeline compresses idle time into axis breaks

Status: accepted; implemented in the web recorder (`web/src/engine/timeline/warp.ts`, `fit.ts`, `renderer.ts`). Amends the brief's "linear time axis" for the recorder's timeline.

Context: the recorder's timeline drew virtual time on one linear axis. A
payment's events come in bursts a few milliseconds long separated by
seconds of nothing: the clean story sends its messages in 50 ms and then
waits about 2 s for its deadline timers; the caught bug spends 2.6 s
between its first send and the violation, most of it idle. On a linear
axis that fits the whole payment, each burst is a few pixels wide and its
labels cannot be read; on one that keeps the bursts readable, most of the
payment is off screen. The fourth design review found that the default
view showed neither the whole payment nor a readable part of it, and that
the freeze-frame put several steps on one pixel.

Decision: the axis is linear in segments. Long idle gaps between the
events worth drawing (the payment's events, and the edges of node-down
periods, so a crash band is never hidden) become breaks of a fixed width
on screen:

- Gaps are taken longest first. A gap becomes a break when it is at least twice the
  median gap between the events, and drawn linearly at the fitted (or the
  readable) scale it would take more than 1.5 times the room a break
  takes; at most six breaks, and none within 60 px of another, so breaks
  never read as clutter. A linear margin on each side of a break keeps the
  events beside it clear of it.
- The viewport is linear in "axis nanoseconds" (`TimeWarp.u`), so zoom,
  pan and hit-testing work as before; virtual time maps to and from axis
  time exactly.
- Each break is drawn with zigzag edges across the plot and the ruler, and
  the note row under it says how much time it cuts: "2.0 s idle", or
  "0.45 s, 6 events" when the payment has events inside it.
- Ticks are round, per stretch between breaks, and never repeat a value;
  the ruler names its unit once.
- A message that crosses a break is drawn as two stubs, one leaving its
  sender and one reaching its receiver, each broken at its open end and
  noted with where and when the other end is.
- The freeze-frame uses the same axis over its chain, with every gap
  between steps eligible, so its steps spread across the plot.

Why not a logarithmic or fisheye axis: both distort every interval, so no
two message durations can be compared by eye, and both still place events
of one burst on adjacent pixels. Breaks keep each stretch linear and say
exactly how much time they leave out.

Costs:

- The distance between two events on either side of a break is not
  proportional to time; the break's note gives the time it cuts.
- Fitting does more work per payment (choosing breaks), once per fit, not
  per frame.
- A message crossing a break has no continuous line between its ends.

## Amended 2026-12-05

The fifth design review found that equal-width segments starved the
bursts that carry the story, that a message crossing a break read as two
unrelated stubs, that a crash and restart could fall inside an "idle"
break, and that labels drifted far from their arrows. The axis and the
layout change as follows; the parts above that these replace no longer
hold.

- Segment widths follow content. Each segment between two breaks gets
  width in proportion to the events it holds that carry labels (in a
  freeze-frame, the chain's events), and at least room for its widest
  label (and, at 1366 px, for the label of a message that leaves it across
  a break); a segment of one instant gets a short linear span. Time stays
  linear inside a segment. The least widths take at most half the plot.
  This holds for every fit, desktop and phone (`warp.ts` `allotWidths`).
- Outside the fitted extent the axis runs at gain 1, so panning past the
  payment shows real time, not a stretched copy of its last segment.
- A break never holds a node-down or partition period of the payment's
  nodes, an event of the selected payment, or the playhead's event. A
  node-down band is labelled with its node and length ("switch down,
  36 ms") and the crash is marked where it happens.
- At most one break per 80 px of plot (50 px in a freeze-frame), so a
  phone's ruler keeps stretches wide enough for ticks.
- A message that crosses a break is one arrow: solid in the segments,
  dashed across each break, labelled once near its sender with how long
  it was in flight ("Credit, delayed 1.02 s"). This replaces the two
  stubs; the last cost listed above no longer applies.
- Ticks: one unit and one precision per ruler; a segment of one instant
  gets a tick at its instant; the ruler keeps at least three ticks, with
  labels clear of the breaks.
- Break notes read "0.24 s idle", every note of an axis in one unit and
  one precision.

The layout rules, tested on every story fixture at 1366 px (890 x 300)
and 390 px (338 x 318) in `stories.layout.test.ts`:

1. No label overlaps another label, a chip, a step badge, a glyph, or an
   arrow other than its own.
2. A leader is at most 24 px and crosses no other arrow; a label lies
   within 24 px of its own arrow. A label without such a place is counted
   in a "+N unlabelled" note.
3. State chips along a lane read in time order.
4. A break holds idle time only (above).
5. At 1366 px every arrow of a payment of at most 40 events is labelled;
   in a freeze-frame every arrow of the causal chain is, at both sizes.
6. A message across a break is one arrow from its send, labelled when
   rule 5 asks.
7. The ruler keeps at least three ticks, none repeated.
8. Step badges keep clear of each other and of the violation's diamond.

On a phone the default view fits the whole selected payment, and an
arrow's label may sit on its own line or over a break's zigzag, on an
opaque pill, when the segments leave no room beside it.

## Amended 2026-12-06

The sixth review found the playhead line about 75 ms from its own badge in
focus mode (the line was interpolated between the payment's events, the
badge used the event's time), arrows cut at the window edge ending on a
lane they never reach, step badges over the violation's diamond, and
arbitrary tick values after breaks. Changes:

- The playhead line, its badge, and in-flight dots take their x from one
  mapping of the current event's time through the warp. A fit treats the
  playhead's time as content, so the playhead never lies in a break.
- A segment that holds only timers of the payment, and no message, goes
  behind a break; segment width goes to segments with messages.
- An arrow that leaves the window ends at the edge on a line aimed at its
  target lane, with a note naming the target and its time.
- Ticks are round values (1, 2, or 5 times a power of ten) per segment; a
  segment where none fits has no tick. No tick label lies within 4 px of
  the playhead's badge or of a break. Every time in the recorder (badge,
  notes, captions, readout, event table) uses the axis unit.
- Bursts of identical retries fold into one arrow with a count, except on
  the freeze-frame chain and the narrated steps.

Rule 7 now keeps at least three ticks, two on a canvas under 400 px wide.
Rule 8 now asks for 2 px between badges, badges clear of the diamond's
outline, and leaders of at most 16 px. The rules are also tested at the
canvas sizes the app measures: 890 x 270 at 1366 px and 964 x 386 at
1440 px. Rule 5 holds at every playback step at 1440 px; at 1366 px one
arrow of the clean and recovery payments can fall into the "+1 unlabelled"
note at some steps, a gap recorded in docs/STATUS.md.

## Amended 2026-12-06 (second)

The seventh review found story 2 and the bug story with most of their time
uncut, labels stacked over arrows, chips that abut, and tests that only
played each story from its opening. Changes:

- A payment of more than 40 events opens on a window around the playhead
  when its labels need more room than the plot gives (0.6 label pixels per
  plot pixel), at least 480 label pixels wide so a phone keeps a whole
  burst. A window edge that cuts a message costs half a message.
- Widths and compression apply in every view. A message that crosses a
  quiet gap takes after-room only up to a share of the gap, so later breaks
  are kept. A down period that holds the payment's events may hold a break.
  A gap drawn wider than its break would cost becomes a break when that cuts
  more idle time and keeps every stretch with content at its least width.
- On a phone the lane names are short and the gutter 46 px, so the plot is
  at least 280 px. Lanes are of equal height on desktop; a phone keeps the
  client lane at 24 px.
- Labels are drawn last, on opaque pills; glyphs and arrow strokes are
  obstacles. A label stays within 160 px of its arrow's sender end, and may
  sit on its own arrow. "+N unlabelled" notes that would abut merge, and
  read "+N" when the row is full; the tooltip names what they hold.
- An arrow's broken-end note is placed before labels, and may read as the
  receiver alone. A band's name may read as the node alone.
- Ticks either side of a break are at least 32 px apart.

The layout rules are tested at every event and playback step of every
story, in both traffic modes, at 890 x 302, 890 x 270, 964 x 398,
964 x 386, and 338 x 318. Two stories stay short of F4's labelling target;
docs/STATUS.md lists them.

## Amended 2026-12-06 (third)

The eighth review found freeze-frame breaks with nothing between them,
stretches without a time, unexplained grey marks, badges in the note row,
text under 11 px, and phone lanes without roles. Changes:

- A freeze-frame draws its chain alone. Its fit keeps open only stretches
  that hold chain events, so the payment's other events fall inside breaks,
  and each break's note counts them ("0.44 s, 5 events"). An arrow that
  crosses a break is dashed there.
- A last break with timers alone before it reaches back to the last
  message, the gaps between those timers folded in.
- Each stretch between breaks reads a time: a stretch with no round tick
  gets one at its first event, to a thousandth of the unit. Round ticks of
  one stretch are at least 64 px apart on a desktop (as close as 38 px when
  the ruler would have fewer than four), 38 px on a phone; tick numbers keep
  8 px from the playhead's time.
- Notes in the row under the lanes keep 8 px apart, and a break's note may
  reach one and a half times its width from the break.
- Step badges at one instant fan out above their point, inside the lanes,
  never below into the note row; they keep clear of each other, of the
  diamond, and of every label (rule 8).
- An arrow's label stays within 12 px of its arrow's ends in x, and out of
  a node-down band its arrow does not enter (rule 8). Shortened, it keeps
  its fault ("CancelReply (delayed)") before it is the name alone.
- A state chip may reach past its lane's edge as long as its middle is in
  the lane.
- Chips, notes, lane roles and the axis title are 11 px; tick numbers stay
  10 px. The fits weigh 6.7 px a character.
- On a phone the gutter is 56 px: each lane shows its role under its name
  ("payer", "payee", "app"), and the plot keeps at least 270 of 338 px.
- The layout tests measure text as Chromium draws JetBrains Mono: 7 px a
  character at 11 px, 6 px at 10 px.

## Amended 2026-12-06 (fourth)

The ninth review found the narrated step's arrow unlabelled at the window's
edge, labels left of their arrows and across breaks and outages, edge notes
without a message name, and three counters that disagreed. Changes:

- Labels are placed in order of need: on a phone the state chip at the
  playhead first, then the arrow of the narrated step and the selected
  payment's in-flight arrows, then the rest. Any arrow label may sit over
  the playhead's line as a last resort.
- An arrow cut by the window's edge ends in a note naming the message, its
  peer and its time ("ReserveReply to switch, 1.423 s"; "Credit from
  bank2, 0.090 s"), in the lanes near the cut end or, without room there,
  in the note row. A stub of at least 6 px is kept in view so every cut
  arrow has an end to carry it.
- A label lies within its arrow's x-span plus 12 px, never left of its
  start, and in the axis segment of its start (the point where it comes
  into view), never across a break. It enters no node-down band its arrow
  does not; an arrow that starts or ends on a band's edge does not enter it.
  The band's edges carry a crash mark and a restart mark, both in the
  legend.
- The fits reserve room for each message's label after its send and after
  the window's last delivery; a phone windows short payments too, and the
  window prefers edges that cut no message. The view follows the narrated
  step with a 1% margin.
- On a phone the note row holds one "+N unlabelled" note; a break's note
  may reach two and a half times its width from its break.
- In all-traffic mode the selected payment keeps its focus strokes; other
  payments are 1 px at 30% opacity in one hue.
- In a freeze-frame a lane where no chain event happens is a 20 px named
  row; the chain's lanes share the rest.
- Labels use the CamelCase message names of docs/PROTOCOL.md (the pushed
  status is a StatusReply), then the result, then the target where it is
  ambiguous. Timer chips are italic with a clock glyph.
- The layout tests check these rules at every step of every story at every
  measured size. Views where a cut arrow's note or the narrated step's
  label finds no room are counted per story and size (H1_MISSES, mostly on
  a phone), as are phone steps over three unlabelled (H6_MISSES); the
  counts may only fall.

## Amended 2026-12-06 (fifth)

The tenth review found step badges drawn over each other while the layout
rule for badges passed, a chip on the narrated arrow's head, the phone's
restart step without its outage, and all traffic hard to tell from focus.
The tests drew 964x398 and 386 at 1440 px; the recorder drew 366 to 378,
as the timeline's height followed the legend's. Changes:

- The timeline's height follows the screen only. Its sizes are listed in
  one module that the layout tests draw and the e2e captures check.
- The layout tests record what the renderer draws (paths, arcs, pills,
  text) and check the drawn shapes: step badges keep 4 px apart (was 2)
  and off arrowheads; labels keep off event dots and arrowheads.
- An arrowhead is an arrow's last 12 px. Labels, state chips and step
  badges keep off it; a label may sit right of an end's dot instead.
- At a node's restart, or the payment's step after it, a busy payment's
  window reaches back over the outage to the payment's last event before
  the crash, with as much room again after the playhead, unless that takes
  more than two plots of labels; the window serves those two steps only. A
  phone may cut the idle middle of the outage. A story step past the end of
  a window's view fits the window again.
- Other payments in all-traffic mode are 1 px at 40% opacity in one hue
  (was 30%), with the note "+N messages of M other payments", or "+N of M
  other payments" where the note row has no room.
- In a freeze-frame the causal chain's arrows are labelled before every
  chip and timer, in causal order.
- On a phone the client's lane names its role, "app".
- Not changed: the window is not moved to put the step at 35% to 75% of the
  plot, and edge notes are not kept to the half of the note row at their
  edge, as both left more cut arrows without notes (H1). The tests count
  the views opened with the step outside that range (J1_MISSES); the
  counts may only fall.

## Amended 2026-12-09

The eleventh review found step badges that read as piled at the violation
while the layout tests over drawn shapes passed. The badges were drawn
where the tests put them; the tests drew the freeze-frame without the
focus ring the recorder draws around the violation, and no rule kept a
badge off a delayed message's clock or off the playhead's line. Changes:

- Step badges keep 4 px from the violation's diamond and the focus ring
  around it, from the playhead's line and the violation's, and from every
  clock and cross except their own event's, which a badge sits on.
- Two badges at one point fan out on a ring as far out as their leaders
  reach, either side of a line through the point; a badge on an arrow keeps
  out of that ring.
- The end-to-end tests build the app with `VITE_LAYOUT_PROBE=1`, which lets
  them read the badges, arrowheads, lines, clocks and labels the timeline
  drew, and check these rules on the freeze-frame at 1366, 1440 and 390 px
  in both themes. Production builds never set the flag, so the hook is
  removed from them; the size budget check fails a build that carries it.
- Every node-down band in view is named, however narrow: on the band
  ("switch down, 0.036 s", "switch down", "down"), else in the row under
  it. A break that cuts an outage reads "switch down, 0.027 s" ("down,
  0.027 s" where the row is full), never "idle". This replaces the rule
  that named a band only where 84 px of it was in view.
- The note of an arrow cut by the window's edge, in the row under the
  lanes, sits in the half of the row at the edge its arrow crosses, after
  the event counts at that edge; without room there whole, it reads "Credit
  →" or "← Credit" and its tooltip reads it whole. An arrow with an end note
  in its lanes, or with both end notes placed, has no label between them;
  the narrated step's arrow and those in flight keep theirs while their
  notes are in the row, and so does a label that counts a burst ("×2").
- One wording per kind of note: "+N unlabelled", "0.079 s idle" ("switch
  down, 0.027 s" for an outage), "38 messages of 3 other payments". The row
  first gives up the event counts' longer forms ("← 8 earlier", then "←
  8"); only where it still has no room does a break's note read its span
  alone and a count "+N" (docs/STATUS.md, known issues). Break notes are
  placed left to right, or right to left where that places more of them
  whole.
- On a phone, with all traffic, the other payments' messages are 6 px ticks
  at each end, leaving the sender's lane and reaching the receiver's, not
  lines across the lanes.
