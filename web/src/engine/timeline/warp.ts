/** A stretch of virtual time the axis compresses into a fixed width: nothing worth drawing happens in it. */
export interface AxisBreak {
  /** Virtual times in nanoseconds; from < to. */
  readonly from: number;
  readonly to: number;
}

/**
 * The time axis of the timeline: linear inside each segment between two
 * breaks, with every break compressed to the same width. Each segment has
 * its own scale (its gain, axis nanoseconds per nanosecond of virtual
 * time), so a short burst of many events can take more room than a long
 * stretch of few (allotWidths). The gains apply inside the axis's extent
 * (the fitted events); before and after it the gain is 1, so the rest of the
 * run keeps the fitted linear scale. Positions on the axis are "axis
 * nanoseconds": equal to virtual time up to the first break when every gain
 * is 1. The viewport is linear in axis nanoseconds, so a window, a zoom, and
 * a pan work as on a linear axis. With no breaks and gain 1 the axis is
 * virtual time itself.
 */
export class TimeWarp {
  static readonly IDENTITY = new TimeWarp([], 0);

  /** Sorted and disjoint. */
  readonly breaks: readonly AxisBreak[];
  /** Width of each break on the axis, in axis nanoseconds. */
  readonly width: number;
  /** Gain of each segment: before the first break (index 0), then after each break. */
  readonly gains: readonly number[];
  /** Axis position where break i starts. */
  private readonly starts: Float64Array;
  /** The span of virtual time the gains apply to, or null for all of it. */
  readonly extent: AxisBreak | null;

  /**
   * `gains` has one entry per segment (breaks.length + 1); it is ignored,
   * and every gain is 1, when it has another length or when breaks had to
   * be dropped for overlapping or being empty.
   */
  constructor(breaks: readonly AxisBreak[], width: number, gains: readonly number[] = [], extent: AxisBreak | null = null) {
    const sorted = breaks.filter((b) => b.to > b.from).sort((a, b) => a.from - b.from);
    const disjoint: AxisBreak[] = [];
    for (const b of sorted) {
      const last = disjoint.at(-1);
      if (last !== undefined && b.from < last.to) continue;
      disjoint.push(b);
    }
    this.breaks = disjoint;
    this.width = Math.max(0, width);
    const valid = disjoint.length === breaks.length && gains.length === disjoint.length + 1 && gains.every((g) => g > 0 && Number.isFinite(g));
    this.gains = valid ? [...gains] : disjoint.map(() => 1).concat(1);
    this.extent = valid && extent !== null && extent.from <= (disjoint[0]?.from ?? extent.from) && extent.to >= (disjoint.at(-1)?.to ?? extent.to) ? extent : null;
    this.starts = new Float64Array(disjoint.length);
    disjoint.forEach((b, i) => {
      const prev = disjoint[i - 1];
      const segStart = prev === undefined ? b.from : (this.starts[i - 1] ?? 0) + this.width;
      const origin = prev === undefined ? b.from : prev.to;
      this.starts[i] = segStart + (this.gains[i] ?? 1) * (b.from - origin);
    });
  }

  /** The number of breaks that start at or before time t. */
  private countFrom(t: number): number {
    let lo = 0;
    let hi = this.breaks.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((this.breaks[mid]?.from ?? 0) <= t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** Axis position and virtual time where segment k (0 before the first break) starts its linear run. */
  private origin(k: number): { readonly u: number; readonly t: number } {
    if (k === 0) {
      const b = this.breaks[0];
      return b === undefined ? { u: 0, t: 0 } : { u: b.from, t: b.from };
    }
    return { u: (this.starts[k - 1] ?? 0) + this.width, t: this.breaks[k - 1]?.to ?? 0 };
  }

  /** Axis position of virtual time t. Inside a break, time moves across its width linearly. */
  u(t: number): number {
    const e = this.extent;
    if (e !== null && t < e.from) return this.inner(e.from) - (e.from - t);
    if (e !== null && t > e.to) return this.inner(e.to) + (t - e.to);
    return this.inner(t);
  }

  /** u() inside the extent. */
  private inner(t: number): number {
    const k = this.countFrom(t);
    const b = this.breaks[k - 1];
    if (b !== undefined && t < b.to) return (this.starts[k - 1] ?? 0) + ((t - b.from) * this.width) / (b.to - b.from);
    const o = this.origin(k);
    return o.u + (this.gains[k] ?? 1) * (t - o.t);
  }

  /** Virtual time at axis position u: the inverse of u(). */
  t(u: number): number {
    const e = this.extent;
    if (e !== null) {
      const lo = this.inner(e.from);
      const hi = this.inner(e.to);
      if (u < lo) return e.from - (lo - u);
      if (u > hi) return e.to + (u - hi);
    }
    let lo = 0;
    let hi = this.breaks.length;
    // The number of breaks whose axis start is at or before u.
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((this.starts[mid] ?? 0) <= u) lo = mid + 1;
      else hi = mid;
    }
    const b = this.breaks[lo - 1];
    if (b !== undefined) {
      const start = this.starts[lo - 1] ?? 0;
      if (u < start + this.width) return b.from + ((u - start) * (b.to - b.from)) / Math.max(1e-9, this.width);
    }
    const o = this.origin(lo);
    return o.t + (u - o.u) / (this.gains[lo] ?? 1);
  }

  /** Axis position where break i starts. */
  axisFrom(i: number): number {
    return this.starts[i] ?? 0;
  }

  /** Gain of the segment holding time t, or 0 inside a break. */
  gainAt(t: number): number {
    if (this.breakAt(t) !== null) return 0;
    const e = this.extent;
    if (e !== null && (t < e.from || t > e.to)) return 1;
    return this.gains[this.countFrom(t)] ?? 1;
  }

  /** The break that contains time t strictly inside, or null. */
  breakAt(t: number): AxisBreak | null {
    const b = this.breaks[this.countFrom(t) - 1];
    return b !== undefined && t > b.from && t < b.to ? b : null;
  }

  /** Whether two warps compress the same stretches to the same width at the same gains. */
  equals(o: TimeWarp): boolean {
    if (o === this) return true;
    if (o.width !== this.width || o.breaks.length !== this.breaks.length) return false;
    return (
      this.breaks.every((b, i) => {
        const c = o.breaks[i];
        return c?.from === b.from && c.to === b.to;
      }) &&
      this.gains.every((g, i) => o.gains[i] === g) &&
      o.extent?.from === this.extent?.from &&
      o.extent?.to === this.extent?.to
    );
  }
}

/** At most this many breaks, so the axis still reads as time. */
const MAX_BREAKS = 6;
/** A plot takes one break per this many pixels, so a phone's ruler keeps stretches wide enough for ticks. */
const PX_PER_BREAK = 80;
/** A gap becomes a break only when, drawn linearly, it would take this many times the room a break takes. */
const BREAK_GAIN = 1.5;
/** A gap is idle when it is at least this many times the median gap between the events. */
const IDLE_RATIO = 2;
/** Anchors this close to an edge of a kept span, as a share of its length, belong to the edge, not inside it. */
const EDGE_SHARE = 0.01;
/** The fewest pixels of linear axis between two breaks, besides their margins. */
const MIN_STRETCH_PX = 60;
/** The width of a segment that holds none of the weighted events, and the most of the plot it takes. */
const EMPTY_SEGMENT_PX = 28;
const EMPTY_SHARE = 0.04;
/** The least width of a segment that holds weighted events. */
const MIN_SEGMENT_PX = 40;
/** The most of a segment's width kept after its last event for a leaving message's label. */
const AFTER_SHARE = 0.6;
/** The most of a break's idle time that room for a leaving message's label may take, so the break stays. */
const AFTER_GAP_SHARE = 0.5;
/** How many times the segments are laid out again for the room their labels reach past their last anchor. */
const REACH_PASSES = 3;
/** The least room before a segment's single instant. */
const INSTANT_LEAD_PX = 12;
/** The shortest time the axis draws linearly, so a burst at one instant still has a width. */
const MIN_LINEAR_NS = 1000;

/** On-screen sizes of a break for a plot `plotPx` wide: the break itself, and the linear margin kept on each side. */
export function breakSizes(plotPx: number): { readonly gap: number; readonly margin: number } {
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  return { gap: clamp(plotPx * 0.02, 8, 16), margin: clamp(plotPx * 0.02, 4, 16) };
}

/**
 * The coarsest scale, in nanoseconds per pixel, at which no `binPx`-wide
 * strip holds more than `perBin` of `marks` (sorted times), or Infinity
 * when there are too few marks to crowd a strip.
 */
export function readableScale(marks: readonly number[], binPx: number, perBin: number): number {
  let tightest = Infinity;
  for (let i = 0; i + perBin < marks.length; i++) tightest = Math.min(tightest, (marks[i + perBin] ?? 0) - (marks[i] ?? 0));
  return Math.max(MIN_LINEAR_NS / binPx, tightest / binPx);
}

/** An event that sets the width of its segment: its time, and the width of its label in pixels. */
export interface Weight {
  readonly t: number;
  readonly px: number;
  /**
   * How far right of its time the label reaches, in pixels: a message's label starts at its sender and stays in
   * its segment (design review 9, H2 and H3), so the segment keeps that room after its last send.
   */
  readonly reach?: number;
  /** Only the room its label reaches: the event does not weigh in its segment's share (a delivery). */
  readonly only?: boolean;
}

/** A message by its send and delivery times, and the width of the label it takes when it crosses a break. */
export interface Crossing {
  readonly from: number;
  readonly to: number;
  readonly px: number;
}

/** Options of chooseBreaks. */
export interface BreakOptions {
  /** A finer scale, in nanoseconds per pixel, at which the events read (readableScale). */
  readonly scale?: number;
  /** The fewest pixels of linear axis between two breaks. */
  readonly minStretchPx?: number;
  /** The least linear margin on each side of a break, in pixels. */
  readonly margin?: number;
  /** Node-down and partition periods: no break crosses an edge of one, and one with no anchor inside is cut only with `cutEmpty`. */
  readonly keep?: readonly AxisBreak[];
  /** Let a break cut the middle of a kept span with no anchor inside, its edges staying in view (a phone, J1). */
  readonly cutEmpty?: boolean;
  /**
   * The events whose number sets each segment's width (allotWidths): a
   * freeze-frame's chain, or the payment's labelled events. The widest of
   * their labels sets the segment's least width. Without them every anchor
   * counts, with no label.
   */
  readonly weights?: readonly Weight[];
  /** Messages that, when they cross a break, need room for their label beside their sender. */
  readonly crossings?: readonly Crossing[];
  /** The most pixels a segment's least width may ask for, so one long label does not starve the others. */
  readonly maxMinPx?: number;
  /** One break at most per this many pixels of plot (default PX_PER_BREAK). */
  readonly pxPerBreak?: number;
  /**
   * Times of the events that keep a segment open (sorted): a payment's
   * messages, state changes, postings, and violation, and the playhead.
   * When given, a segment between two breaks that holds none of them (only
   * timers) goes behind one break with its neighbours, and only segments
   * that hold one get a share of the width. Without it every segment counts.
   */
  readonly content?: readonly number[];
}

/**
 * Compresses the long gaps between `anchors` (sorted virtual times of the
 * events worth drawing) for a fit of the whole range into `plotPx` pixels.
 * A break costs room on screen (its own width and a linear margin on each
 * side, so the events beside it keep space for their labels), so gaps are
 * taken longest first while each, drawn linearly at the scale the fit would
 * use (or the finer scale at which `scale` says the marks read), would take
 * more than BREAK_GAIN times that cost. Two bursts far apart then each get
 * room, and an evenly spread payment keeps a linear axis. A gap is taken
 * only when it is IDLE_RATIO times the median gap, only `o.minStretchPx`
 * (default MIN_STRETCH_PX) or more from the breaks already taken, and never
 * across an edge of a span of `o.keep`, nor inside one that holds no anchor
 * of its own, so a break holds idle time only and never hides a crash or a
 * restart. `o.margin`
 * widens the margins breakSizes gives. The segments between the breaks then
 * get their widths by content (allotWidths).
 */
export function chooseBreaks(anchors: readonly number[], plotPx: number, o: BreakOptions = {}): TimeWarp {
  const keep = o.keep ?? [];
  // The edges of every kept span are anchors too, so each gap lies wholly inside or outside a kept span.
  const all = [...anchors];
  const first = anchors[0];
  const last = anchors.at(-1);
  if (first === undefined || last === undefined || last <= first) return TimeWarp.IDENTITY;
  for (const k of keep) for (const t of [k.from, k.to]) if (t > first && t < last) all.push(t);
  all.sort((a, b) => a - b);
  // A kept span with events of its own inside (a payment's retries lost while a node is down) may be cut between
  // them, its start and end staying in view, so a long outage does not hold the whole axis linear (design review 7,
  // F1); one with none inside is the story itself there (a crash and its restart) and stays whole, but on a phone
  // (`cutEmpty`), where whole it took most of the plot and pushed the restart to the window's edge, its middle may
  // be cut, the band drawn through the break (design review 10, J1).
  const cuttable = (k: AxisBreak) => o.cutEmpty === true || anchors.some((t) => t > k.from + (k.to - k.from) * EDGE_SHARE && t < k.to - (k.to - k.from) * EDGE_SHARE);
  const sizes = breakSizes(plotPx);
  const gap = sizes.gap;
  const margin = Math.max(sizes.margin, o.margin ?? 0);
  const scale = o.scale ?? Infinity;
  const minStretchPx = o.minStretchPx ?? MIN_STRETCH_PX;
  const cost = gap + 2 * margin;
  const gaps: AxisBreak[] = [];
  for (let i = 1; i < all.length; i++) {
    const from = all[i - 1] ?? 0;
    const to = all[i] ?? 0;
    if (to > from && !keep.some((k) => k.from < to && k.to > from && !cuttable(k))) gaps.push({ from, to });
  }
  gaps.sort((a, b) => b.to - b.from - (a.to - a.from) || a.from - b.from);
  // The typical spacing of the events: a gap is idle only when it is far longer.
  const typical = gaps[Math.floor(gaps.length / 2)];
  const usual = typical === undefined ? 0 : typical.to - typical.from;
  const chosen: AxisBreak[] = [];
  const maxBreaks = Math.min(MAX_BREAKS, Math.floor(plotPx / (o.pxPerBreak ?? PX_PER_BREAK)));
  let linear = last - first;
  // The edges of a kept span keep their segments open too, so no merge hides a node-down period.
  const content = o.content === undefined ? null : [...o.content, ...keep.flatMap((k) => [k.from, k.to])].sort((a, b) => a - b);
  for (const g of gaps) {
    const room = plotPx - (chosen.length + 1) * cost;
    if (chosen.length >= maxBreaks || room <= 0) break;
    const len = g.to - g.from;
    const nsPerPx = Math.min(scale, Math.max(MIN_LINEAR_NS, linear) / (plotPx - chosen.length * cost));
    if (len < IDLE_RATIO * usual || len / nsPerPx < BREAK_GAIN * cost) break;
    // Breaks a few pixels apart read as clutter, and their notes would not fit: keep a stretch between them.
    if (chosen.some((c) => Math.max(c.from - g.to, g.from - c.to) / nsPerPx < minStretchPx)) continue;
    chosen.push(g);
    linear -= len;
  }
  // A last break with timers alone before it reaches back to the last content: the timers fire with nothing else of
  // the payment around them, the gaps between them fold into the break (mergeQuiet), and the room goes to the
  // payment's messages (design review 8, G2).
  const lastContent = content?.at(-1);
  const lastBreak = chosen.reduce<AxisBreak | undefined>((a, c) => (a === undefined || c.from > a.from ? c : a), undefined);
  if (content !== null && lastContent !== undefined && lastBreak !== undefined && lastBreak.from >= lastContent && !holds(content, lastContent + 1, lastBreak.from)) {
    for (const g of gaps) if (g.from >= lastContent && g.to <= lastBreak.from && !chosen.includes(g)) chosen.push(g);
  }
  const build = (list: readonly AxisBreak[]) => {
    if (list.length === 0) return TimeWarp.IDENTITY;
    const sorted = [...list].sort((a, b) => a.from - b.from);
    return allotWidths(all, content === null ? sorted : mergeQuiet(sorted, content), plotPx, {
      gap,
      margin,
      weights: o.weights ?? anchors.map((t) => ({ t, px: 0 })),
      crossings: o.crossings ?? [],
      maxMinPx: o.maxMinPx ?? plotPx / 3,
      content,
    });
  };
  let warp = build(chosen);
  // Then the idle gaps that the scales the segments get draw wide: a busy segment's own scale can make a gap of a
  // few milliseconds inside it wider than a break, while the gap's burst on either side starves. Each becomes a
  // break, widest first, so every burst gets width by what it holds (design review 7, F1).
  const pxPerAxisNs = plotPx / Math.max(MIN_LINEAR_NS, last - first);
  const px = (w: TimeWarp, a: number, b: number) => (w.u(b) - w.u(a)) * pxPerAxisNs;
  const tried = new Set<AxisBreak>(chosen);
  while (chosen.length < maxBreaks) {
    const w = warp;
    let best: AxisBreak | null = null;
    let widest = BREAK_GAIN * cost;
    for (const g of gaps) {
      if (tried.has(g) || g.to - g.from < IDLE_RATIO * usual) continue;
      const wide = px(w, g.from, g.to);
      if (wide <= widest) continue;
      // A stretch of timers alone between it and a break folds into one break with both (mergeQuiet): no stretch to keep.
      const between = (c: AxisBreak): [number, number] => (c.to <= g.from ? [c.to, g.from] : [g.to, c.from]);
      const quiet = (c: AxisBreak) => content !== null && !holds(content, ...between(c));
      if (chosen.some((c) => !quiet(c) && px(w, ...between(c)) < minStretchPx)) continue;
      best = g;
      widest = wide;
    }
    if (best === null) break;
    tried.add(best);
    const next = build([...chosen, best]);
    // Kept only when the axis cuts more idle time with it: allotWidths drops a break whose margins meet.
    const cut = (x: TimeWarp) => x.breaks.reduce((n, b) => n + b.to - b.from, 0);
    if (cut(next) <= cut(warp)) continue;
    // And only when every stretch it leaves between two breaks is still wide enough for a tick and a note each.
    const stretches = next.breaks.slice(1).map((b, i) => [next.breaks[i]?.to ?? 0, b.from] as const);
    if (stretches.some(([a, b]) => (content === null || holds(content, a, b)) && px(next, a, b) < minStretchPx)) continue;
    chosen.push(best);
    warp = next;
  }
  return warp;
}

/** Whether a sorted list of times holds one in [from, to]. */
function holds(times: readonly number[], from: number, to: number): boolean {
  let lo = 0;
  let hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((times[mid] ?? 0) < from) lo = mid + 1;
    else hi = mid;
  }
  return lo < times.length && (times[lo] ?? 0) <= to;
}

/**
 * Breaks (sorted) with every segment between two of them that holds no
 * `content` time folded into one break with its neighbours: a stretch of
 * timers alone reads as idle time, and its note counts the timers.
 */
function mergeQuiet(breaks: readonly AxisBreak[], content: readonly number[]): AxisBreak[] {
  const out: AxisBreak[] = [];
  for (const b of breaks) {
    const last = out.at(-1);
    if (last !== undefined && !holds(content, last.to, b.from)) out[out.length - 1] = { from: last.from, to: b.to };
    else out.push(b);
  }
  return out;
}

/** Sizes allotWidths works with, in pixels, and the events that weigh. */
interface Allotment {
  readonly gap: number;
  readonly margin: number;
  readonly weights: readonly Weight[];
  readonly crossings: readonly Crossing[];
  readonly maxMinPx: number;
  /** Times that keep a segment open (BreakOptions.content), or null when every segment counts. */
  readonly content: readonly number[] | null;
}

/**
 * Splits `total` pixels among segments in proportion to `weight`, segment i
 * getting at least `min[i]` (water-filling: a segment whose share is below
 * its minimum gets the minimum, and the rest share what is left). When the
 * minimums alone exceed the total, they are scaled down to fit it.
 */
export function shareOut(total: number, weight: readonly number[], min: readonly number[]): number[] {
  const n = weight.length;
  if (n === 0) return [];
  const floor = min.reduce((s, x) => s + x, 0);
  if (floor >= total) return weight.map((_, i) => (total * (min[i] ?? 0)) / Math.max(1e-9, floor));
  const fixed = new Array<boolean>(n).fill(false);
  for (;;) {
    let rest = total;
    let w = 0;
    let free = 0;
    weight.forEach((x, i) => {
      if (fixed[i] === true) rest -= min[i] ?? 0;
      else {
        w += Math.max(0, x);
        free++;
      }
    });
    const share = weight.map((x, i) => (fixed[i] === true ? (min[i] ?? 0) : w <= 0 ? rest / free : (rest * Math.max(0, x)) / w));
    // The segment furthest below its minimum is fixed first; the others are shared again.
    let worst = -1;
    share.forEach((x, i) => {
      const short = (min[i] ?? 0) - x;
      if (fixed[i] !== true && short > 0 && (worst < 0 || short > (min[worst] ?? 0) - (share[worst] ?? 0))) worst = i;
    });
    if (worst < 0) return share;
    fixed[worst] = true;
  }
}

/** One segment between two breaks while widths are allotted. */
interface Segment {
  /** Times of its first and last anchor. */
  readonly from: number;
  readonly to: number;
  weight: number;
  /** The widest label of its weighted events, in pixels. */
  label: number;
  /** Room asked for after its last event, for the label of a message that leaves it across a break. */
  after: number;
}

/**
 * The axis for `breaks` (chosen gaps between the anchors, sorted) over a
 * plot `plotPx` wide. Each segment between two breaks gets width in
 * proportion to the weighted events it holds, and at least room for its
 * widest label and for the label of a message that leaves it across a
 * break (at most `maxMinPx`; the least widths take at most half the
 * plot). Inside, it is linear at the scale that gives its events that
 * width; a segment of one instant puts its instant where the room asked for
 * after it still fits. A margin of `margin` pixels on each side of a break,
 * at the scale of its segment, keeps the events beside it clear of it. A
 * break whose margins would meet is dropped, and the rest are allotted
 * again.
 */
function allotWidths(anchors: readonly number[], breaks: readonly AxisBreak[], plotPx: number, a: Allotment): TimeWarp {
  let gaps = [...breaks];
  // Room each segment keeps after its last anchor for the labels that reach past it (Weight.reach), found by laying
  // the segments out and asking again, as the room depends on the segment's own scale.
  let reachAfter: number[] = [];
  for (let pass = 0; ; pass++) {
    const segments: Segment[] = [];
    let start = anchors[0] ?? 0;
    for (const g of gaps) {
      segments.push({ from: start, to: g.from, weight: 0, label: 0, after: 0 });
      start = g.to;
    }
    segments.push({ from: start, to: anchors.at(-1) ?? start, weight: 0, label: 0, after: 0 });
    // A segment that holds no content (the payment's first stretch of timers) gets the least width only.
    const open = (s: Segment) => a.content === null || holds(a.content, s.from, s.to);
    // The payment's last stretch of timers alone goes behind the last break, which then ends the axis just after it.
    const lastSeg = segments.at(-1);
    const tail = gaps.length > 0 && lastSeg !== undefined && !open(lastSeg) ? segments.pop() : undefined;
    const at = (t: number) => segments.find((x) => t >= x.from && t <= x.to);
    for (const w of a.weights) {
      const s = at(w.t);
      if (s === undefined || !open(s) || w.only === true) continue;
      s.weight++;
      s.label = Math.max(s.label, w.px);
    }
    for (const c of a.crossings) {
      const s = at(c.from);
      if (s !== undefined && c.to > s.to) s.after = Math.max(s.after, c.px);
    }
    segments.forEach((s, i) => {
      s.after = Math.max(s.after, reachAfter[i] ?? 0);
    });
    const room = plotPx - gaps.length * (a.gap + 2 * a.margin) + (tail === undefined ? 0 : a.margin);
    const empty = Math.min(EMPTY_SEGMENT_PX, plotPx * EMPTY_SHARE);
    const wanted = segments.map((s) => (s.weight > 0 ? Math.min(a.maxMinPx, Math.max(MIN_SEGMENT_PX, s.label + 8, s.after)) : empty));
    // The least widths take at most half the room, so the weighted events still share most of it.
    const floor = wanted.reduce((x, y) => x + y, 0);
    const mins = floor <= room / 2 ? wanted : wanted.map((x) => (x * room) / 2 / floor);
    const widths = shareOut(room, segments.map((s) => s.weight), mins);
    // Axis nanoseconds per pixel: the linear scale the whole range would take, so axis time stays near virtual time.
    const nsPerPx = Math.max(MIN_LINEAR_NS, (anchors.at(-1) ?? 0) - (anchors[0] ?? 0)) / Math.max(1, plotPx);
    const layout = segments.map((s, i) => {
      const w = widths[i] ?? 1;
      const span = s.to - s.from;
      if (span < MIN_LINEAR_NS) {
        // One instant: a short linear span, placed so the room asked for after it fits, else centred.
        // The first segment needs no room before its instant: the fit pads the plot already.
        const afterPx = i === 0 ? w - INSTANT_LEAD_PX : Math.max(w / 2, Math.min(s.after, w - INSTANT_LEAD_PX));
        const afterNs = (afterPx / w) * MIN_LINEAR_NS;
        return { gain: (w * nsPerPx) / MIN_LINEAR_NS, before: MIN_LINEAR_NS - afterNs - span, after: afterNs };
      }
      // Room after the last event for the label of a message that leaves across the break; the events keep the rest.
      // At most what half the idle time of the break after it gives at this segment's scale (see `out` below).
      const idle = ((gaps[i]?.to ?? 0) - (gaps[i]?.from ?? 0)) * AFTER_GAP_SHARE;
      const afterPx = Math.min(s.after, w * AFTER_SHARE, (idle * w) / (span + idle));
      const gain = ((w - afterPx) * nsPerPx) / span;
      return { gain, before: 0, after: (afterPx * nsPerPx) / gain };
    });
    // The margin beside a break, in the time of the segment it belongs to, beyond any room for an instant.
    const marginNs = (i: number) => (a.margin * nsPerPx) / (layout[i]?.gain ?? 1);
    // The room for a leaving message's label comes out of the idle time after the segment, never more than half of
    // what the margins leave of it: taken whole, it emptied the break, the break was dropped, and the room moved on to
    // the next break until the burst and the idle stretches after it were one linear segment (design review 7, F1).
    const out = gaps.map((g, i) => {
      const to = g.to - (layout[i + 1]?.before ?? 0) - marginNs(i + 1);
      const from = g.from + marginNs(i);
      return { from: from + Math.min(layout[i]?.after ?? 0, Math.max(0, (to - from) * AFTER_GAP_SHARE)), to };
    });
    // A tail break holds the last timers, just past the last of them, and nothing follows it.
    const end = tail === undefined ? (segments.at(-1)?.to ?? 0) + (layout.at(-1)?.after ?? 0) : tail.to + 1;
    const lastOut = out.at(-1);
    if (tail !== undefined && lastOut !== undefined) {
      out[out.length - 1] = { from: lastOut.from, to: end };
      layout.push({ gain: 1, before: 0, after: 0 });
    }
    const bad = out.findIndex((b) => b.to - b.from <= 0);
    const extent = { from: (segments[0]?.from ?? 0) - (layout[0]?.before ?? 0), to: end };
    if (bad < 0) {
      // The labels that reach past their segment's last anchor at these scales, where a break follows it.
      const short = segments.map((s, i) => {
        const gain = layout[i]?.gain ?? 1;
        const kept = ((layout[i]?.after ?? 0) * gain) / nsPerPx;
        let need = 0;
        for (const w of a.weights) if (w.reach !== undefined && w.t >= s.from && w.t <= s.to) need = Math.max(need, w.reach - ((s.to - w.t) * gain) / nsPerPx);
        return i < gaps.length && need > kept + 1 ? need : 0;
      });
      if (pass >= REACH_PASSES || short.every((x) => x === 0)) return new TimeWarp(out, a.gap * nsPerPx, layout.map((l) => l.gain), extent);
      reachAfter = segments.map((_, i) => Math.max(reachAfter[i] ?? 0, (short[i] ?? 0) + 2));
      continue;
    }
    gaps = gaps.filter((_, i) => i !== bad);
    reachAfter = [];
    if (gaps.length === 0) return TimeWarp.IDENTITY;
  }
}
