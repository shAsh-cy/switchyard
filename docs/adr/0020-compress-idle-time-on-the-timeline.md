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
