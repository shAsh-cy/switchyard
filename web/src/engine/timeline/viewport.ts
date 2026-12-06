import { Duration } from "../../gen/constants.ts";

/** Zoom level that means "fit": the level a viewport starts at. Matches the recorder's default zoom. */
export const FIT_ZOOM = 18;
/** Bounds for the zoom level, relative to FIT_ZOOM: from 1/256 of the fitted scale to 4096 times it. */
export const MIN_ZOOM = FIT_ZOOM / 256;
export const MAX_ZOOM = FIT_ZOOM * 4096;
/** One press of a zoom button or key. */
export const ZOOM_STEP = 1.5;

/** The finest scale: one pixel per 100 ns. */
const MIN_NS_PER_PX = 100;
/** Fraction of the plot left empty on each side of a fitted range. */
export const FIT_PAD = 0.06;
/**
 * How near the plot's edges the playhead may come, as a share of its width, before the view follows it: inside a
 * payment fitted with its narrow margins (fit.ts, PAYMENT_PAD), its first and last events stay where the fit put them.
 */
export const FOLLOW_MARGIN = 0.01;
/** The narrowest fitted range, so a payment of one instant still has room. */
const MIN_FIT_NS = Duration.Millisecond;

export function clampZoom(level: number): number {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, level));
}

/** The zoom level after one step in or out. */
export function zoomStep(level: number, dir: 1 | -1): number {
  return clampZoom(dir === 1 ? level * ZOOM_STEP : level / ZOOM_STEP);
}

/** Width of the strip readability is judged on, in CSS pixels. */
export const READABLE_BIN_PX = 100;
/** Most labelled marks (messages sent, state changes) a strip that wide can carry legibly. */
export const READABLE_MARKS = 8;


/** A range of events by sequence number, both ends included. */

export interface SeqRange {
  readonly from: number;
  readonly to: number;
}

/** The virtual times of a range's first and last event, in order, for fitting it into view. */
export function seqRange(times: { timeOf(seq: number): number }, r: SeqRange): [number, number] {
  const a = times.timeOf(r.from);
  const b = times.timeOf(r.to);
  return a <= b ? [a, b] : [b, a];
}


/**
 * The visible window of a linear axis: which position sits at the left edge
 * of the plot, and how many nanoseconds one CSS pixel spans. Positions are
 * axis nanoseconds (TimeWarp), equal to virtual time on an axis without
 * breaks. Zoom
 * is a level relative to a fitted range: at FIT_ZOOM the range fills the
 * plot; twice the level shows half the time.
 */
export class TimelineViewport {
  /** Virtual time at the left edge of the plot. */
  t0 = 0;
  nsPerPx: number = Duration.Millisecond;
  private width = 1;
  private fitNsPerPx: number = Duration.Millisecond;
  private level = FIT_ZOOM;
  /** The whole run, so panning and zooming out stop at its ends. */
  private runStart: number;
  private runEnd: number;

  constructor(runStart: number, runEnd: number) {
    this.runStart = runStart;
    this.runEnd = Math.max(runStart + 1, runEnd);
  }

  /** Sets the ends of the run, for an axis with breaks (TimeWarp), where they move with the breaks. */
  setBounds(runStart: number, runEnd: number): void {
    this.runStart = runStart;
    this.runEnd = Math.max(runStart + 1, runEnd);
  }

  get plotWidth(): number {
    return this.width;
  }

  get zoom(): number {
    return this.level;
  }

  get spanNs(): number {
    return this.nsPerPx * this.width;
  }

  get t1(): number {
    return this.t0 + this.spanNs;
  }

  setWidth(px: number): void {
    const w = Math.max(1, px);
    if (w === this.width) return;
    const centre = this.t0 + this.spanNs / 2;
    this.fitNsPerPx *= this.width / w;
    this.width = w;
    this.nsPerPx = this.scaleFor(this.level);
    this.t0 = centre - this.spanNs / 2;
    this.clamp();
  }

  private maxNsPerPx(): number {
    return Math.max(MIN_NS_PER_PX, ((this.runEnd - this.runStart) * 2) / this.width);
  }

  private scaleFor(level: number): number {
    return Math.max(MIN_NS_PER_PX, Math.min(this.maxNsPerPx(), (this.fitNsPerPx * FIT_ZOOM) / level));
  }

  /** Fits [fromNs, toNs] into the plot with a margin and resets the zoom level to FIT_ZOOM. */
  fit(fromNs: number, toNs: number): void {
    const mid = (fromNs + toNs) / 2;
    const span = Math.max(MIN_FIT_NS, toNs - fromNs);
    this.fitNsPerPx = Math.max(MIN_NS_PER_PX, span / (this.width * (1 - 2 * FIT_PAD)));
    this.level = FIT_ZOOM;
    this.nsPerPx = this.scaleFor(this.level);
    this.t0 = mid - this.spanNs / 2;
    this.clamp();
  }

  /** Sets the zoom level, keeping the time under plot x `anchorPx` where it is. */
  setZoom(level: number, anchorPx: number = this.width / 2): void {
    const next = clampZoom(level);
    const anchor = this.t0 + anchorPx * this.nsPerPx;
    this.level = next;
    this.nsPerPx = this.scaleFor(next);
    this.t0 = anchor - anchorPx * this.nsPerPx;
    this.clamp();
  }

  /** Moves the window by a drag of dx pixels: positive dx shows earlier times. */
  panBy(dxPx: number): void {
    this.t0 -= dxPx * this.nsPerPx;
    this.clamp();
  }

  /**
   * Brings time t into view if it lies outside the inner part of the window,
   * placing it at `at` (a fraction of the width). Returns whether it moved.
   */
  ensureVisible(t: number, margin = 0.04, at = 0.35): boolean {
    const span = this.spanNs;
    if (t >= this.t0 + span * margin && t <= this.t0 + span * (1 - margin)) return false;
    this.t0 = t - span * at;
    this.clamp();
    return true;
  }

  /** Plot x of a time, in CSS pixels from the left edge of the plot. */
  x(t: number): number {
    return (t - this.t0) / this.nsPerPx;
  }

  time(xPx: number): number {
    return this.t0 + xPx * this.nsPerPx;
  }

  private clamp(): void {
    const span = this.spanNs;
    const lo = this.runStart - span * 0.5;
    const hi = this.runEnd - span * 0.5;
    this.t0 = Math.max(lo, Math.min(hi, this.t0));
  }
}
