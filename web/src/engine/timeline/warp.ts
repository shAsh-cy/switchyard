/** A stretch of virtual time the axis compresses into a fixed width: nothing worth drawing happens in it. */
export interface AxisBreak {
  /** Virtual times in nanoseconds; from < to. */
  readonly from: number;
  readonly to: number;
}

/**
 * The time axis of the timeline: linear inside each segment, with every
 * break compressed to the same width. Positions on the axis are "axis
 * nanoseconds": equal to virtual time before the first break, and shifted
 * left by what each earlier break saved after it. The viewport is linear in
 * axis nanoseconds, so a window, a zoom, and a pan work as on a linear axis.
 * With no breaks the axis is virtual time itself.
 */
export class TimeWarp {
  static readonly IDENTITY = new TimeWarp([], 0);

  /** Sorted and disjoint. */
  readonly breaks: readonly AxisBreak[];
  /** Width of each break on the axis, in axis nanoseconds. */
  readonly width: number;
  /** Axis nanoseconds saved by the breaks before break i (index i), and by all of them (last index). */
  private readonly saved: Float64Array;

  constructor(breaks: readonly AxisBreak[], width: number) {
    const sorted = breaks.filter((b) => b.to - b.from > width).sort((a, b) => a.from - b.from);
    const disjoint: AxisBreak[] = [];
    for (const b of sorted) {
      const last = disjoint.at(-1);
      if (last !== undefined && b.from < last.to) continue;
      disjoint.push(b);
    }
    this.breaks = disjoint;
    this.width = Math.max(0, width);
    this.saved = new Float64Array(disjoint.length + 1);
    disjoint.forEach((b, i) => {
      this.saved[i + 1] = (this.saved[i] ?? 0) + (b.to - b.from - this.width);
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

  /** Axis position of virtual time t. Inside a break, time moves across its width linearly. */
  u(t: number): number {
    const k = this.countFrom(t);
    const b = this.breaks[k - 1];
    if (b === undefined) return t;
    const before = this.saved[k - 1] ?? 0;
    if (t < b.to) return b.from - before + ((t - b.from) * this.width) / (b.to - b.from);
    return t - (this.saved[k] ?? 0);
  }

  /** Virtual time at axis position u: the inverse of u(). */
  t(u: number): number {
    let lo = 0;
    let hi = this.breaks.length;
    // The number of breaks whose axis start is at or before u.
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.axisFrom(mid) <= u) lo = mid + 1;
      else hi = mid;
    }
    const b = this.breaks[lo - 1];
    if (b === undefined) return u;
    const start = this.axisFrom(lo - 1);
    if (u < start + this.width) return b.from + ((u - start) * (b.to - b.from)) / Math.max(1, this.width);
    return u + (this.saved[lo] ?? 0);
  }

  /** Axis position where break i starts. */
  axisFrom(i: number): number {
    return (this.breaks[i]?.from ?? 0) - (this.saved[i] ?? 0);
  }

  /** The break that contains time t strictly inside, or null. */
  breakAt(t: number): AxisBreak | null {
    const b = this.breaks[this.countFrom(t) - 1];
    return b !== undefined && t > b.from && t < b.to ? b : null;
  }

  /** Whether two warps compress the same stretches to the same width. */
  equals(o: TimeWarp): boolean {
    if (o === this) return true;
    if (o.width !== this.width || o.breaks.length !== this.breaks.length) return false;
    return this.breaks.every((b, i) => {
      const c = o.breaks[i];
      return c?.from === b.from && c.to === b.to;
    });
  }
}

/** At most this many breaks, so the axis still reads as time. */
const MAX_BREAKS = 6;
/** A gap becomes a break only when, drawn linearly, it would take this many times the room a break takes. */
const BREAK_GAIN = 1.5;
/** A gap is idle when it is at least this many times the median gap between the events. */
const IDLE_RATIO = 2;
/** The fewest pixels of linear axis between two breaks, besides their margins. */
const MIN_STRETCH_PX = 60;
/** The shortest time the axis draws linearly, so a burst at one instant still has a width. */
const MIN_LINEAR_NS = 1000;

/** On-screen sizes of a break for a plot `plotPx` wide: the break itself, and the linear margin kept on each side. */
export function breakSizes(plotPx: number): { readonly gap: number; readonly margin: number } {
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  return { gap: clamp(plotPx * 0.02, 12, 16), margin: clamp(plotPx * 0.02, 8, 16) };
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

/** Options of chooseBreaks. */
export interface BreakOptions {
  /** A finer scale, in nanoseconds per pixel, at which the events read (readableScale). */
  readonly scale?: number;
  /** The fewest pixels of linear axis between two breaks. */
  readonly minStretchPx?: number;
  /** The least linear margin on each side of a break, in pixels. */
  readonly margin?: number;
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
 * only when it is IDLE_RATIO times the median gap, and only
 * `o.minStretchPx` (default MIN_STRETCH_PX) or more from the breaks
 * already taken. `o.margin` widens the margins breakSizes gives.
 */
export function chooseBreaks(anchors: readonly number[], plotPx: number, o: BreakOptions = {}): TimeWarp {
  const first = anchors[0];
  const last = anchors.at(-1);
  if (first === undefined || last === undefined || last <= first) return TimeWarp.IDENTITY;
  const sizes = breakSizes(plotPx);
  const gap = sizes.gap;
  const margin = Math.max(sizes.margin, o.margin ?? 0);
  const scale = o.scale ?? Infinity;
  const minStretchPx = o.minStretchPx ?? MIN_STRETCH_PX;
  const cost = gap + 2 * margin;
  const gaps: AxisBreak[] = [];
  for (let i = 1; i < anchors.length; i++) {
    const from = anchors[i - 1] ?? 0;
    const to = anchors[i] ?? 0;
    if (to > from) gaps.push({ from, to });
  }
  gaps.sort((a, b) => b.to - b.from - (a.to - a.from) || a.from - b.from);
  // The typical spacing of the events: a gap is idle only when it is far longer.
  const typical = gaps[Math.floor(gaps.length / 2)];
  const usual = typical === undefined ? 0 : typical.to - typical.from;
  const chosen: AxisBreak[] = [];
  let linear = last - first;
  for (const g of gaps) {
    const room = plotPx - (chosen.length + 1) * cost;
    if (chosen.length >= MAX_BREAKS || room <= 0) break;
    const len = g.to - g.from;
    const nsPerPx = Math.min(scale, Math.max(MIN_LINEAR_NS, linear) / (plotPx - chosen.length * cost));
    if (len < IDLE_RATIO * usual || len / nsPerPx < BREAK_GAIN * cost) break;
    // Breaks a few pixels apart read as clutter, and their notes would not fit: keep a stretch between them.
    if (chosen.some((c) => Math.max(c.from - g.to, g.from - c.to) / nsPerPx < minStretchPx)) continue;
    chosen.push(g);
    linear -= len;
  }
  if (chosen.length === 0) return TimeWarp.IDENTITY;
  // The fitted scale with the breaks in place: the time drawn linearly over the pixels the breaks leave.
  const nsPerPx = Math.max(MIN_LINEAR_NS, linear) / (plotPx - chosen.length * cost);
  const m = margin * nsPerPx;
  return new TimeWarp(
    chosen.map((g) => ({ from: g.from + m, to: g.to - m })),
    gap * nsPerPx,
  );
}
