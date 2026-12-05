import { EventKind } from "../../gen/constants.ts";
import type { TraceDecoder } from "../trace/decoder.ts";
import { FIT_PAD, READABLE_BIN_PX, READABLE_MARKS, densestWindow, readableSpan } from "./viewport.ts";
import { TimeWarp, chooseBreaks, readableScale } from "./warp.ts";

/** What the fits read: event kinds, times, and node-down periods. TimelineModel provides them. */
export interface FitSource {
  readonly decoder: Pick<TraceDecoder, "kind">;
  timeOf(seq: number): number;
  /** Node-down periods by seq; their edges stay outside axis breaks, so a band is never hidden. */
  readonly crashes?: readonly { readonly start: number; readonly end: number }[];
}

/** A fitted view: the axis, and the range of it to show, in axis nanoseconds (TimeWarp). */
export interface ViewFit {
  readonly warp: TimeWarp;
  readonly from: number;
  readonly to: number;
}

/** The linear margin beside each break of a freeze-frame, in pixels, on a plot wide enough. */
const CHAIN_MARGIN_PX = 40;

/** Events that carry a label on the timeline: a message sent, a state change, a violation. */
function isMark(kind: number): boolean {
  return kind === EventKind.EvSend || kind === EventKind.EvTransition || kind === EventKind.EvViolation;
}

/** The pixels a fitted range spans: the plot without its margins (TimelineViewport.fit). */
function fittedPx(plotPx: number): number {
  return Math.max(1, plotPx * (1 - 2 * FIT_PAD));
}

/**
 * The axis for `events` (seqs, in order): their times, and the edges of
 * node-down periods between the first and the last, are the anchors whose
 * long gaps become breaks (chooseBreaks).
 */
function warpFor(model: FitSource, events: readonly number[], plotPx: number): TimeWarp {
  const times = events.map((s) => model.timeOf(s));
  const first = times[0] ?? 0;
  const last = times.at(-1) ?? 0;
  const anchors = [...times];
  for (const c of model.crashes ?? []) {
    for (const t of [model.timeOf(c.start), model.timeOf(c.end)]) if (t > first && t < last) anchors.push(t);
  }
  anchors.sort((a, b) => a - b);
  const marks = events.filter((s) => isMark(model.decoder.kind(s))).map((s) => model.timeOf(s));
  return chooseBreaks(anchors, fittedPx(plotPx), { scale: readableScale(marks, READABLE_BIN_PX, READABLE_MARKS) });
}

/**
 * The legible part of the payment's events from `from` to `to` (seqs) on
 * the axis `warp`: the whole stretch when it reads, else as much of it from
 * `from` as readableSpan allows.
 */
function spanFrom(model: FitSource, warp: TimeWarp, events: readonly number[], from: number, to: number, plotPx: number): [number, number] {
  const marks: number[] = [];
  for (const s of events) {
    if (s >= from && s <= to && isMark(model.decoder.kind(s))) marks.push(warp.u(model.timeOf(s)));
  }
  const start = warp.u(model.timeOf(from));
  const end = warp.u(model.timeOf(to));
  const span = readableSpan(marks, plotPx);
  if (span === null) return [start, end];
  if (span[1] < (marks.at(-1) ?? end)) return [start, span[1]];
  // The marks read: end on the last event (a delivery, a timer after the last mark) when the marks still read so.
  const whole = Math.max(end, span[1]);
  const wide = densestWindow(marks, ((whole - start) * READABLE_BIN_PX) / fittedPx(plotPx)) <= READABLE_MARKS;
  return [start, wide ? whole : span[1]];
}

/**
 * The whole payment, first event to last, however dense: what "Fit the
 * payment" shows. Long idle gaps are axis breaks. Null for a payment
 * without events.
 */
export function wholeFit(model: FitSource, events: readonly number[], plotPx: number): ViewFit | null {
  const first = events[0];
  const last = events.at(-1);
  if (first === undefined || last === undefined) return null;
  const warp = warpFor(model, events, plotPx);
  return { warp, from: warp.u(model.timeOf(first)), to: warp.u(model.timeOf(last)) };
}

/**
 * The view a selected payment opens on, for a plot `plotPx` wide: the
 * whole payment, with its long idle gaps compressed into axis breaks, when
 * it can be drawn legibly; else its opening, as long as readableSpan
 * allows. When the playhead (`atSeq`, for a link to a later event) lies
 * beyond that opening, the range starts instead at the payment's last
 * labelled event at or before the playhead, so it opens among its
 * neighbours. Null for a payment without events.
 */
export function defaultFit(model: FitSource, events: readonly number[], plotPx: number, atSeq = 0): ViewFit | null {
  const first = events[0];
  const last = events.at(-1);
  if (first === undefined || last === undefined) return null;
  const warp = warpFor(model, events, plotPx);
  const opening = spanFrom(model, warp, events, first, last, plotPx);
  if (atSeq < 1 || warp.u(model.timeOf(Math.min(atSeq, last))) <= opening[1]) return { warp, from: opening[0], to: opening[1] };
  let from = first;
  for (const s of events) {
    if (s > atSeq) break;
    if (isMark(model.decoder.kind(s))) from = s;
  }
  const [a, b] = spanFrom(model, warp, events, from, last, plotPx);
  return { warp, from: a, to: b };
}

/**
 * The view of a freeze-frame: its chain (`chain`, seqs in order) from the
 * first step to the last, with the long gaps between the chain's events
 * compressed into breaks, so steps close in time spread over the plot.
 */
export function chainFit(model: FitSource, chain: readonly number[], plotPx: number): ViewFit | null {
  const first = chain[0];
  const last = chain.at(-1);
  if (first === undefined || last === undefined) return null;
  const times = chain.map((s) => model.timeOf(s));
  // Every gap between steps may become a break, however close, so the steps spread over the plot; the
  // margins leave room for a step's badge on a message that leaves or reaches a break.
  const warp = chooseBreaks(times, fittedPx(plotPx), { minStretchPx: 0, margin: Math.min(CHAIN_MARGIN_PX, plotPx * 0.08) });
  return { warp, from: warp.u(model.timeOf(first)), to: warp.u(model.timeOf(last)) };
}
