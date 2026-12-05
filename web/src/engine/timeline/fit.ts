import { EventKind } from "../../gen/constants.ts";
import { invariantName, msgName, stateName, timerName } from "../model/describe.ts";
import type { TraceDecoder } from "../trace/decoder.ts";
import type { Lane, TimelineModel } from "./model.ts";
import { FIT_PAD, READABLE_BIN_PX, READABLE_MARKS, densestWindow, readableSpan } from "./viewport.ts";
import { TimeWarp, chooseBreaks, readableScale, type AxisBreak, type Crossing, type Weight } from "./warp.ts";

/** A period by seq: a node down, or a partition. */
interface Period {
  readonly start: number;
  readonly end: number;
}

/**
 * What the fits read: event kinds and times, node-down and partition
 * periods, and, to size the segments for their labels, the names of
 * messages, states, and timers and the payment's messages. TimelineModel
 * provides them (onLanes).
 */
export interface FitSource {
  readonly decoder: Pick<TraceDecoder, "kind"> & Partial<Pick<TraceDecoder, "msg" | "stateTo" | "result">>;
  timeOf(seq: number): number;
  /** The payment's messages by their send and delivery (or drop) seqs. */
  readonly flights?: readonly { readonly send: number; readonly end: number }[];
  /** Node-down periods by seq; no axis break cuts into one, so a band is never hidden. */
  readonly crashes?: readonly Period[];
  /** Partitions by seq, kept whole like node-down periods. */
  readonly partitions?: readonly Period[];
}

/** A fitted view: the axis, and the range of it to show, in axis nanoseconds (TimeWarp). */
export interface ViewFit {
  readonly warp: TimeWarp;
  readonly from: number;
  readonly to: number;
}

/**
 * Below this many pixels of plot (a phone), the default view fits the whole
 * payment however dense, and only the arrows near the playhead are labelled.
 */
const NARROW_PLOT_PX = 400;
/** A payment of at most this many events opens whole, every arrow labelled. */
const SHORT_PAYMENT = 40;

/** Events that carry a label on the timeline: a message sent, a state change, a timer, a violation. */
function isMark(kind: number): boolean {
  return kind === EventKind.EvSend || kind === EventKind.EvTransition || kind === EventKind.EvViolation || kind === EventKind.EvTimer;
}

/** The pixels a fitted range spans: the plot without its margins (TimelineViewport.fit). */
function fittedPx(plotPx: number): number {
  return Math.max(1, plotPx * (1 - 2 * FIT_PAD));
}

/** A freeze-frame takes one break at most per this many pixels of plot. */
const CHAIN_PX_PER_BREAK = 50;

/** Width of a character of an arrow's label (11 px mono, semibold) and of a chip's (10 px), as the renderer draws them. */
const ARROW_CHAR_PX = 6.7;
const CHIP_CHAR_PX = 6.1;
/** What a message's label adds when it crosses a break: ", delayed 1.02 s". */
const DELAY_NOTE = ", delayed 1.02 s".length;

/**
 * A payment's view as the recorder draws it: the node-down and partition
 * periods of the nodes on its lanes, which no break may cut, and the
 * payment's messages (`txn`).
 */
export function onLanes(model: Pick<TimelineModel, "decoder" | "timeOf" | "crashes" | "partitions" | "flightsOf" | "flightSend" | "flightEnd">, lanes: readonly Lane[], txn: bigint | null = null): FitSource {
  const nodes = new Set(lanes.flatMap((l) => l.nodes));
  const flights = txn === null ? [] : Array.from(model.flightsOf(txn), (i) => ({ send: model.flightSend[i] ?? 0, end: model.flightEnd[i] ?? 0 }));
  return {
    decoder: model.decoder,
    timeOf: (s) => model.timeOf(s),
    crashes: model.crashes.filter((c) => nodes.has(c.node)),
    partitions: model.partitions.filter((p) => nodes.has(p.node) && nodes.has(p.peer)),
    flights,
  };
}

/** About how wide an event's label is drawn, in pixels: a message's short name, a chip, a timer's name, the violation. */
function labelPx(model: FitSource, seq: number): number {
  const d = model.decoder;
  switch (d.kind(seq)) {
    case EventKind.EvSend:
      return msgName(d.msg?.(seq) ?? 0).length * ARROW_CHAR_PX + 6;
    case EventKind.EvTransition:
      return stateName(d.stateTo?.(seq) ?? 0).length * CHIP_CHAR_PX + 10;
    case EventKind.EvTimer:
      return timerName(d.result?.(seq) ?? 0).length * CHIP_CHAR_PX + 4;
    case EventKind.EvViolation:
      return (invariantName(d.result?.(seq) ?? 0).length + " broken".length) * CHIP_CHAR_PX + 10;
    default:
      return 0;
  }
}

/** The events that weigh in a view: their times and label widths. */
function weightsOf(model: FitSource, seqs: readonly number[]): Weight[] {
  return seqs.filter((s) => isMark(model.decoder.kind(s))).map((s) => ({ t: model.timeOf(s), px: labelPx(model, s) }));
}

/** The payment's delivered messages from seq `from` to `to`, with the label each takes across a break. */
function crossingsOf(model: FitSource, from: number, to: number): Crossing[] {
  const d = model.decoder;
  return (model.flights ?? [])
    .filter((f) => f.send >= from && f.end <= to)
    .map((f) => ({ from: model.timeOf(f.send), to: model.timeOf(f.end), px: (msgName(d.msg?.(f.send) ?? 0).length + DELAY_NOTE) * ARROW_CHAR_PX + 6 }));
}

/** Node-down and partition periods that overlap [from, to], as spans of virtual time no break may cut. */
function keptSpans(model: FitSource, from: number, to: number): AxisBreak[] {
  const out: AxisBreak[] = [];
  for (const p of [...(model.crashes ?? []), ...(model.partitions ?? [])]) {
    const a = model.timeOf(p.start);
    const b = model.timeOf(p.end);
    if (b >= from && a <= to) out.push({ from: a, to: b });
  }
  return out;
}

/** How a view's axis is built (warpFor). */
interface WarpPlan {
  /** Times that must stay in view, off every break: the playhead. */
  readonly extra?: readonly number[];
  /** The events whose number and labels set the segments' widths. */
  readonly weights: readonly Weight[];
  readonly minStretchPx?: number;
  readonly pxPerBreak?: number;
  /** Use the whole plot, with no fit margin: the axis's own room before and after its end instants stands for it (rangeOf). */
  readonly whole?: boolean;
}

/**
 * The axis for `events` (seqs, in order): their times, and the plan's
 * extra times, are the anchors whose long gaps become breaks
 * (chooseBreaks); node-down and partition periods are never cut; each
 * segment's width follows the weighted events in it, and leaves room for
 * the label of a message that crosses a break.
 */
function warpFor(model: FitSource, events: readonly number[], plotPx: number, plan: WarpPlan): TimeWarp {
  const anchors = [...events.map((s) => model.timeOf(s)), ...(plan.extra ?? [])].sort((a, b) => a - b);
  const first = anchors[0] ?? 0;
  const last = anchors.at(-1) ?? 0;
  const marks = events.filter((s) => isMark(model.decoder.kind(s))).map((s) => model.timeOf(s));
  return chooseBreaks(anchors, plan.whole === true ? plotPx : fittedPx(plotPx), {
    scale: readableScale(marks, READABLE_BIN_PX, READABLE_MARKS),
    keep: keptSpans(model, first, last),
    weights: plan.weights,
    // On a narrow plot a crossing label runs along the whole arrow; its room after the sender would starve the events.
    crossings: plotPx < NARROW_PLOT_PX ? [] : crossingsOf(model, events[0] ?? 0, events.at(-1) ?? 0),
    minStretchPx: plan.minStretchPx,
    pxPerBreak: plan.pxPerBreak,
  });
}

/** The range to fit for events from time a to time b: the axis's extent when it has breaks, so segments of one instant keep their room. */
function rangeOf(warp: TimeWarp, a: number, b: number, whole = false): ViewFit {
  const e = warp.extent;
  const from = warp.u(Math.min(a, e?.from ?? a));
  const to = warp.u(Math.max(b, e?.to ?? b));
  if (!whole || e === null) return { warp, from, to };
  // The viewport pads a fit by FIT_PAD on each side: fit a range that much inside, so the extent fills the plot.
  const pad = (to - from) * FIT_PAD;
  return { warp, from: from + pad, to: to - pad };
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
  const whole = rangeOf(warp, model.timeOf(from), model.timeOf(to));
  const start = Math.min(whole.from, warp.u(model.timeOf(from)));
  const end = whole.to;
  const span = readableSpan(marks, plotPx);
  if (span === null) return [start, end];
  if (span[1] < (marks.at(-1) ?? end)) return [warp.u(model.timeOf(from)), span[1]];
  // The marks read: end on the last event (a delivery, a timer after the last mark) when the marks still read so.
  const all = Math.max(end, span[1]);
  const wide = densestWindow(marks, ((all - start) * READABLE_BIN_PX) / fittedPx(plotPx)) <= READABLE_MARKS;
  return [start, wide ? all : span[1]];
}

/**
 * The whole payment, first event to last, however dense: what "Fit the
 * payment" shows. Long idle gaps are axis breaks, and each segment between
 * them is as wide as the events it holds ask. Null for a payment without
 * events.
 */
export function wholeFit(model: FitSource, events: readonly number[], plotPx: number, atNs?: number): ViewFit | null {
  const first = events[0];
  const last = events.at(-1);
  if (first === undefined || last === undefined) return null;
  const a = model.timeOf(first);
  const b = model.timeOf(last);
  const extra = atNs !== undefined && atNs > a && atNs < b ? [atNs] : [];
  const warp = warpFor(model, events, plotPx, { extra, weights: weightsOf(model, events) });
  return rangeOf(warp, a, b);
}

/**
 * The view a selected payment opens on, for a plot `plotPx` wide: the
 * whole payment, with its long idle gaps compressed into axis breaks, when
 * it can be drawn legibly or the plot is a phone's; else its opening, as
 * long as readableSpan allows. When the playhead (`atSeq`, for a link to a
 * later event) lies beyond that opening, the range starts instead at the
 * payment's last labelled event at or before the playhead, so it opens
 * among its neighbours. `atNs`, the playhead's time, is never inside a
 * break. Null for a payment without events.
 */
export function defaultFit(model: FitSource, events: readonly number[], plotPx: number, atSeq = 0, atNs?: number): ViewFit | null {
  const first = events[0];
  const last = events.at(-1);
  if (first === undefined || last === undefined) return null;
  // A phone, and a short payment on any screen, see the whole payment.
  if (plotPx < NARROW_PLOT_PX || events.length <= SHORT_PAYMENT) return wholeFit(model, events, plotPx, atNs);
  const a = model.timeOf(first);
  const b = model.timeOf(last);
  const extra = atNs !== undefined && atNs > a && atNs < b ? [atNs] : [];
  const warp = warpFor(model, events, plotPx, { extra, weights: weightsOf(model, events) });
  const opening = spanFrom(model, warp, events, first, last, plotPx);
  if (atSeq < 1 || warp.u(model.timeOf(Math.min(atSeq, last))) <= opening[1]) return { warp, from: opening[0], to: opening[1] };
  let from = first;
  for (const s of events) {
    if (s > atSeq) break;
    if (isMark(model.decoder.kind(s))) from = s;
  }
  const [x, y] = spanFrom(model, warp, events, from, last, plotPx);
  return { warp, from: x, to: y };
}

/**
 * The view of a freeze-frame: its chain (`chain`, seqs in order) from the
 * first step to the last. Long gaps between the payment's events there
 * (`events`; the chain's own when absent) are compressed into breaks, so a
 * break holds idle time only, and each segment is as wide as the chain
 * events it holds ask, so steps close in time spread over the plot.
 */
export function chainFit(model: FitSource, chain: readonly number[], plotPx: number, events: readonly number[] = chain): ViewFit | null {
  const first = chain[0];
  const last = chain.at(-1);
  if (first === undefined || last === undefined) return null;
  const inRange = events.filter((s) => s >= first && s <= last);
  const all = [...new Set([...chain, ...inRange])].sort((p, q) => p - q);
  // Every gap may become a break, however close, so the steps spread over the plot.
  // A chain's steps far apart in time each need a segment: more breaks than a payment's view takes.
  // On a phone the steps need every pixel: the room the axis keeps around its end instants is the only margin.
  const whole = plotPx < NARROW_PLOT_PX;
  const warp = warpFor(model, all, plotPx, { weights: weightsOf(model, chain), minStretchPx: 0, pxPerBreak: CHAIN_PX_PER_BREAK, whole });
  return rangeOf(warp, model.timeOf(first), model.timeOf(last), whole);
}
