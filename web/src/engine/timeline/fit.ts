import { EventKind } from "../../gen/constants.ts";
import { invariantName, msgName, stateName, timerName } from "../model/describe.ts";
import type { TrafficText } from "../payment/traffic.ts";
import type { TraceDecoder } from "../trace/decoder.ts";
import type { Lane, TimelineModel } from "./model.ts";
import { FIT_PAD, READABLE_BIN_PX, READABLE_MARKS, fittedWindow } from "./viewport.ts";
import { TimeWarp, chooseBreaks, readableScale, type AxisBreak, type Crossing, type Weight } from "./warp.ts";

/** A period by seq: a node down, or a partition. */
interface Period {
  readonly start: number;
  readonly end: number;
}

/**
 * What the fits read: event kinds and times, node-down and partition
 * periods, and, to size the segments for their labels, the text the train
 * graph writes on its messages, states, and timers (TrafficText), and the
 * payment's messages. TimelineModel and the run's traffic provide them
 * (onLanes).
 */
export interface FitSource {
  readonly decoder: Pick<TraceDecoder, "kind"> & Partial<Pick<TraceDecoder, "msg" | "stateTo" | "result">>;
  /** The labels the graph draws: a fit measures the same strings. Without it, the trace's names of messages, states and timers. */
  readonly text?: Pick<TrafficText, "sent" | "event">;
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
  /**
   * For a window of a busy payment (paymentFit): its first and last event,
   * and the playhead times the window serves, from `since` up to but not
   * including `until`. A playhead outside them asks for the next window.
   */
  readonly window?: PaymentWindow;
  /**
   * The range reaches past the payment's events to the playhead (playheadFit): a fit made with the playhead before
   * the payment's first event or after its last. Once the playhead is back among the payment's events, the view fits
   * the payment alone again.
   */
  readonly widened?: boolean;
}

/** The part of a busy payment a view shows (ViewFit.window). */
export interface PaymentWindow {
  readonly first: number;
  readonly last: number;
  readonly since: number;
  readonly until: number;
}

/** Below this many pixels of plot (a phone), a crossing's label runs along its arrow and a freeze-frame uses every pixel. */
const NARROW_PLOT_PX = 400;
/** Room on a phone's freeze-frame right of its last step, for the badges beside the violation's diamond. */
const CHAIN_END_PX = 24;

/** Events that carry a label on the timeline: a message sent, a state change, a timer, a violation. */
function isMark(kind: number): boolean {
  return kind === EventKind.EvSend || kind === EventKind.EvTransition || kind === EventKind.EvViolation || kind === EventKind.EvTimer;
}

/** A timer firing, or a stale one ignored: an event that alone leaves a stretch of the payment idle. */
export function isQuiet(kind: number): boolean {
  return kind === EventKind.EvTimer || kind === EventKind.EvIgnored;
}

/** The pixels a fitted range spans: the plot without its margins, `pad` of it on each side (TimelineViewport.fit). */
function fittedPx(plotPx: number, pad: number = FIT_PAD): number {
  return Math.max(1, plotPx * (1 - 2 * pad));
}

/**
 * The margin a payment's view keeps on each side of its events, as a share of the plot: less than the viewport's
 * FIT_PAD, as labels start at their senders and every pixel of the payment's segments is room for them. The
 * first chip and the edge notes need little.
 */
const PAYMENT_PAD = 0.02;

/** A freeze-frame takes one break at most per this many pixels of plot. */
const CHAIN_PX_PER_BREAK = 50;

/**
 * Width of a character of an arrow's label and of a chip's, as the fits weigh them. Both are drawn at 11 px, 7 px a
 * character; the estimate stays a little under that, as a label may run past its event or arrow. A wider one moves
 * short windows: their axis breaks between two arrows that then have no room for their labels, or the playhead
 * comes to the window's right edge.
 */
const ARROW_CHAR_PX = 6.7;
const CHIP_CHAR_PX = 6.7;
/** What a message's label adds when it crosses a break: ", delayed 1.02 s". */
const DELAY_NOTE = ", delayed 1.02 s".length;

/**
 * A payment's view as the recorder draws it: the node-down and partition
 * periods of the nodes on its lanes, which no break may cut, and the
 * payment's messages (`txn`).
 */
export function onLanes(model: Pick<TimelineModel, "decoder" | "timeOf" | "crashes" | "partitions" | "flightsOf" | "flightSend" | "flightEnd">, lanes: readonly Lane[], txn: bigint | null, text: Pick<TrafficText, "sent" | "event">): FitSource {
  const nodes = new Set(lanes.flatMap((l) => l.nodes));
  const flights = txn === null ? [] : Array.from(model.flightsOf(txn), (i) => ({ send: model.flightSend[i] ?? 0, end: model.flightEnd[i] ?? 0 }));
  return {
    decoder: model.decoder,
    timeOf: (s) => model.timeOf(s),
    crashes: model.crashes.filter((c) => nodes.has(c.node)),
    partitions: model.partitions.filter((p) => nodes.has(p.node) && nodes.has(p.peer)),
    flights,
    text,
  };
}

/** The name of the message sent at `seq` as the graph writes it. */
function nameOf(model: FitSource, seq: number): string {
  return model.text?.sent(seq).name ?? msgName(model.decoder.msg?.(seq) ?? 0);
}

/** The text of a state chip, a timer, or a violation as the graph writes it. */
function chipOf(model: FitSource, seq: number, kind: number): string {
  const drawn = model.text?.event(seq)?.text;
  if (drawn !== undefined) return drawn;
  const d = model.decoder;
  if (kind === EventKind.EvTransition) return stateName(d.stateTo?.(seq) ?? 0);
  if (kind === EventKind.EvTimer) return timerName(d.result?.(seq) ?? 0);
  return `${invariantName(d.result?.(seq) ?? 0)} broken`;
}

/** About how wide an event's label is drawn, in pixels: a message's name, a chip, a timer's name, the violation. */
function labelPx(model: FitSource, seq: number): number {
  const kind = model.decoder.kind(seq);
  switch (kind) {
    case EventKind.EvSend:
      return nameOf(model, seq).length * ARROW_CHAR_PX + 6;
    case EventKind.EvTransition:
    case EventKind.EvViolation:
      return chipOf(model, seq, kind).length * CHIP_CHAR_PX + 10;
    case EventKind.EvTimer:
      return chipOf(model, seq, kind).length * CHIP_CHAR_PX + 4;
    default:
      return 0;
  }
}

/** The events that weigh in a view: their times and label widths. */
function weightsOf(model: FitSource, seqs: readonly number[]): Weight[] {
  const reach = (s: number) => reachOf(model, s);
  const out: Weight[] = [];
  for (const s of seqs) {
    const kind = model.decoder.kind(s);
    const t = model.timeOf(s);
    // A message's label starts near its sender and stays in its segment; with the playhead on its send, it
    // starts just right of the playhead's line. Its name at the width it is drawn (7 px a character), its pill, and
    // that clearance.
    if (isMark(kind)) out.push(kind === EventKind.EvSend ? { t, px: labelPx(model, s), reach: reach(s) } : { t, px: labelPx(model, s) });
    // With the playhead on a delivery, the playhead's line may leave its message's label room only right of it.
    else if (kind === EventKind.EvDeliver) out.push({ t, px: 0, reach: reach(s), only: true });
  }
  return out;
}

/** How far right of its message's event a label reaches: its name at the width it is drawn, its pill and clearance. */
function reachOf(model: FitSource, s: number): number {
  return nameOf(model, s).length * DRAWN_CHAR_PX + REACH_PAD_PX;
}

/** A character of a label as Chromium draws it at 11 px, and the pill and the playhead's clearance around a label. */
const DRAWN_CHAR_PX = 7;
const REACH_PAD_PX = 24;

/** The payment's delivered messages from seq `from` to `to`, with the label each takes across a break. */
function crossingsOf(model: FitSource, from: number, to: number): Crossing[] {
  return (model.flights ?? [])
    .filter((f) => f.send >= from && f.end <= to)
    .map((f) => ({ from: model.timeOf(f.send), to: model.timeOf(f.end), px: (nameOf(model, f.send).length + DELAY_NOTE) * ARROW_CHAR_PX + 6 }));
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
  /**
   * The fit margin on each side as a share of the plot (FIT_PAD when absent); 0 uses the whole plot, the axis's own
   * room before and after its end instants standing for it (rangeOf).
   */
  readonly pad?: number;
  /** Fold stretches of timers alone into breaks, and give width only to stretches with other events (BreakOptions.content). */
  readonly foldTimers?: boolean;
  /**
   * The events that keep a stretch open, when not the payment's events but its timers (foldTimers): a
   * freeze-frame's chain, so the payment's events off it fold into breaks with the idle time around them.
   */
  readonly content?: readonly number[];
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
  const keepOpen = plan.content ?? (plan.foldTimers === true ? events.filter((s) => !isQuiet(model.decoder.kind(s))) : undefined);
  const content = keepOpen === undefined ? undefined : [...keepOpen.map((s) => model.timeOf(s)), ...(plan.extra ?? [])].sort((a, b) => a - b);
  return chooseBreaks(anchors, fittedPx(plotPx, plan.pad), {
    scale: readableScale(marks, READABLE_BIN_PX, READABLE_MARKS),
    keep: keptSpans(model, first, last),
    // On a phone a payment's view may cut the idle middle of an outage, so the steps beside it keep their room.
    cutEmpty: plotPx < NARROW_PLOT_PX && plan.content === undefined,
    weights: plan.weights,
    // On a narrow plot a crossing label runs along the whole arrow; its room after the sender would starve the events.
    crossings: plotPx < NARROW_PLOT_PX ? [] : crossingsOf(model, events[0] ?? 0, events.at(-1) ?? 0),
    minStretchPx: plan.minStretchPx,
    pxPerBreak: plan.pxPerBreak,
    content,
  });
}

/** The range to fit for events from time a to time b: the axis's extent when it has breaks, so segments of one instant keep their room. */
function rangeOf(warp: TimeWarp, a: number, b: number, pad: number = FIT_PAD): ViewFit {
  const e = warp.extent;
  const from = warp.u(Math.min(a, e?.from ?? a));
  const to = warp.u(Math.max(b, e?.to ?? b));
  if (pad === FIT_PAD || (e === null && pad === 0)) return { warp, from, to };
  // The viewport pads a fit by FIT_PAD on each side: fit a range that much inside, so the extent keeps `pad` of the
  // plot on each side.
  const inset = ((to - from) * (1 - (1 - 2 * FIT_PAD) / (1 - 2 * pad))) / 2;
  return { warp, from: from + inset, to: to - inset };
}

/**
 * The view of a selected payment, on every screen: the whole payment, first
 * event to last, however dense, so it opens whole and a link to any of its
 * events opens with that event in view; "Fit the payment" shows the same.
 * Long idle gaps, and stretches of timers alone, are axis breaks, and each
 * segment that holds the payment's messages is as wide as the events it
 * holds ask. `atNs`, the playhead's time, is never inside a break. Null for
 * a payment without events.
 */
export function wholeFit(model: FitSource, events: readonly number[], plotPx: number, atNs?: number): ViewFit | null {
  return playheadFit((head) => wholeRange(model, events, plotPx, atNs, head), atNs);
}

/** wholeFit, its range taken out to `head` when given. */
function wholeRange(model: FitSource, events: readonly number[], plotPx: number, atNs: number | undefined, head: number | undefined): ViewFit | null {
  const first = events[0];
  const last = events.at(-1);
  if (first === undefined || last === undefined) return null;
  const a = Math.min(model.timeOf(first), head ?? Infinity);
  const b = Math.max(model.timeOf(last), head ?? -Infinity);
  const extra = atNs !== undefined && atNs >= a && atNs <= b ? [atNs] : [];
  const warp = warpFor(model, events, plotPx, { extra, weights: weightsOf(model, events), foldTimers: true, pad: PAYMENT_PAD });
  return widen(rangeOf(warp, a, roomAfter(model, events, warp, a, b, plotPx), PAYMENT_PAD), head);
}

/** A fit made out to the playhead is marked so (ViewFit.widened). */
function widen(fit: ViewFit, head: number | undefined): ViewFit {
  return head === undefined ? fit : { ...fit, widened: true };
}

/**
 * The fit of a payment that keeps the playhead at `atNs` in view: the payment's own fit (`fit` without a time) when
 * the window it opens shows the playhead on its fitted extent, as it does for a playhead among the payment's events or
 * after them within the room kept for their labels. Otherwise the fit made out to the playhead: the playhead's time is
 * an anchor of the axis, so the idle time between it and the payment goes into a break, the payment keeps its room,
 * and the plot is not left empty on either side of it.
 */
export function playheadFit(fit: (head: number | undefined) => ViewFit | null, atNs: number | undefined): ViewFit | null {
  const own = fit(undefined);
  return own === null || atNs === undefined || (shows(own, atNs) && !beforeExtent(own, atNs)) ? own : fit(atNs);
}

/**
 * Whether time t is before the fitted extent of an axis that has one: there the axis runs at real time, not at the
 * scale of its first segment, so the playhead's line would stand among the ruler's times at a time they do not read
 * (0 s just left of a tick of 0.045 s).
 */
function beforeExtent(fit: ViewFit, t: number): boolean {
  const e = fit.warp.extent;
  return e !== null && t < e.from;
}

/** Whether the viewport fitted to `fit` shows virtual time t (TimelineViewport.fit). */
export function shows(fit: ViewFit, t: number): boolean {
  const w = fittedWindow(fit.from, fit.to);
  const u = fit.warp.u(t);
  return u >= w.t0 && u <= w.t1;
}

/**
 * The end of a payment's view, `b` or past it: far enough that the label of every message sent (or delivered, with
 * the playhead's line there) near the end fits right of it, from its arrow's start: the
 * segments before a break keep that room (allotWidths); the last keeps it here.
 */
function roomAfter(model: FitSource, events: readonly number[], warp: TimeWarp, a: number, b: number, plotPx: number): number {
  const ua = warp.u(a);
  const ub = warp.u(b);
  const range = ub - ua;
  const plot = plotPx * (1 - 2 * PAYMENT_PAD);
  if (range <= 0 || plot <= 0) return b;
  let extra = 0;
  for (const s of events) {
    const kind = model.decoder.kind(s);
    if (kind !== EventKind.EvSend && kind !== EventKind.EvDeliver) continue;
    const t = model.timeOf(s);
    if (t < a || t > b) continue;
    const reach = reachOf(model, s);
    if (reach >= plot / 2) continue;
    // The room the view gains, in axis units, so the label's reach fits between the event and the view's end.
    extra = Math.max(extra, ((reach * range) / plot - (ub - warp.u(t))) / (1 - reach / plot));
  }
  return extra > 0 ? warp.t(ub + extra) : b;
}

/** A payment of at most this many events always opens whole. */
export const SHORT_PAYMENT = 40;
/**
 * Pixels of label a pixel of plot holds when the labels sit beside their
 * arrows, near their senders: under one, as a label keeps to its own lanes
 * and clear of the other arrows. Measured on the bundled stories (the
 * fewest arrows left unlabelled at every step, stories.layout.test.ts).
 */
const LABEL_PX_PER_PLOT_PX = 0.6;
/** The least label room a window holds, so a phone's window is a whole burst. */
const MIN_WINDOW_LABEL_PX = 480;
/** How much a window's edges at idle gaps count against filling the room (windowOf). */
const EDGE_WEIGHT = 0.25;
/** What each message cut by a window's edge takes off that edge's worth (windowOf). */
const CUT_WEIGHT = 0.5;
/** What a window that cuts none of the payment's messages gains over any that cuts one (windowOf). */
const UNCUT_BONUS = 4;

/** The label pixels each of `seqs` asks for: a message, a state change, a deadline, a violation; a retry like the mark before it, none. */
function labelDemands(model: FitSource, seqs: readonly number[]): number[] {
  const d = model.decoder;
  let last = "";
  return seqs.map((s) => {
    const kind = d.kind(s);
    if (!isMark(kind)) return 0;
    // Identical retries one after another are drawn as one arrow with a count (renderer, retryBursts).
    const key = `${String(kind)}:${String(d.msg?.(s) ?? 0)}:${String(d.stateTo?.(s) ?? 0)}:${String(d.result?.(s) ?? 0)}`;
    const repeat = key === last && kind !== EventKind.EvTransition;
    last = key;
    return repeat ? 0 : labelPx(model, s);
  });
}

/** How much a window's edge at a gap `gap` long is worth, against the typical gap `usual`: 0 inside a burst, 1 at a long idle gap. */
function edgeWorth(gap: number, usual: number): number {
  return Math.max(0, Math.min(1, Math.log10(Math.max(1, gap) / Math.max(1, usual)) / 2));
}

/**
 * The events of a busy payment the view shows around the playhead at time
 * `atNs` (indices lo to hi, exclusive): of the runs of events that hold the
 * playhead's event and ask for no more label room than the plot has, the
 * one that best fills that room and starts and ends at long idle gaps that
 * no message crosses, so a burst is never cut in two when a whole one
 * fits. Null when the whole payment fits, or it has at most SHORT_PAYMENT
 * events.
 */
function windowOf(model: FitSource, events: readonly number[], plotPx: number, atNs: number | undefined): Window | null {
  // A phone labels the few arrows nearest the playhead only, so its window is a burst, not what its labels fill.
  const room = Math.max(plotPx * LABEL_PX_PER_PLOT_PX, MIN_WINDOW_LABEL_PX);
  const ask = labelDemands(model, events);
  const total = ask.reduce((x, y) => x + y, 0);
  // A phone opens a short payment on a window too: whole, its labels would not fit beside their arrows.
  if ((events.length <= SHORT_PAYMENT && plotPx >= NARROW_PLOT_PX) || total <= room) return null;
  const n = events.length;
  const t = (i: number) => model.timeOf(events[i] ?? 0);
  const sum = [0];
  for (const x of ask) sum.push((sum.at(-1) ?? 0) + x);
  const gapAt = (i: number) => (i <= 0 || i >= n ? Infinity : t(i) - t(i - 1));
  const sorted = events.slice(1).map((_, i) => gapAt(i + 1)).sort((x, y) => x - y);
  const usual = sorted[Math.floor(sorted.length / 2)] ?? 0;
  // How many of the payment's messages a window's edge before event i cuts: each leaves an arrow without its sender.
  const index = new Map(events.map((q, i) => [q, i]));
  const cuts = new Array<number>(n + 2).fill(0);
  for (const f of model.flights ?? []) {
    const a = index.get(f.send);
    const b = index.get(f.end) ?? (f.end > (events.at(-1) ?? 0) ? n - 1 : undefined);
    if (a === undefined || b === undefined || b <= a) continue;
    cuts[a + 1] = (cuts[a + 1] ?? 0) + 1;
    cuts[b + 1] = (cuts[b + 1] ?? 0) - 1;
  }
  for (let i = 1; i <= n; i++) cuts[i] = (cuts[i] ?? 0) + (cuts[i - 1] ?? 0);
  const edge = (i: number) => edgeWorth(gapAt(i), usual) - CUT_WEIGHT * (i <= 0 || i >= n ? 0 : (cuts[i] ?? 0));
  // The playhead's event: the last of the payment at or before it.
  let p = 0;
  if (atNs !== undefined) while (p + 1 < n && t(p + 1) <= atNs) p++;
  let best = { lo: p, hi: p + 1, score: -Infinity };
  // A window whose edges cut none of the payment's messages comes before any that cuts one: a cut arrow needs a note
  // at its broken end, and a phone's row under the lanes has room for few.
  const whole = (i: number) => i <= 0 || i >= n || (cuts[i] ?? 0) === 0;
  // The message delivered at the playhead's event is drawn whole: the story step there is its arrow.
  // (Of every event at the playhead's time: the last of them is the playhead's event.)
  let start = p;
  for (let j = p; j >= 0 && t(j) === t(p); j--) {
    const sent = (model.flights ?? []).find((f) => f.end === events[j])?.send;
    if (sent !== undefined) start = Math.min(start, index.get(sent) ?? start);
  }
  // Unless its send is so far back that the labels between would not fit: a long-delayed message's arrival.
  if ((sum[p + 1] ?? 0) - (sum[start] ?? 0) > room) start = p;
  // At a node's restart, or the step after it, the window reaches back over the outage to the payment's last event
  // before the crash, so the band, its crash mark and the commit the crash interrupted are in view,
  // with as much room again for what follows; unless the payment did so much during the outage (its retries lost
  // while the node was down) that the labels from there would take more than OUTAGE_ROOMS plots.
  const found = outageStart(model, events, p, atNs);
  const back = found !== null && (sum[p + 1] ?? 0) - (sum[found.before] ?? 0) <= OUTAGE_ROOMS * room ? found : null;
  if (back !== null) start = Math.min(start, back.before);
  const cap = back === null ? room : (sum[p + 1] ?? 0) - (sum[start] ?? 0) + room;
  for (let lo = start; lo >= 0; lo--) {
    for (let hi = p + 1; hi <= n; hi++) {
      const used = (sum[hi] ?? 0) - (sum[lo] ?? 0);
      if (used > cap && hi > p + 1) break;
      const score = Math.min(1, used / room) + EDGE_WEIGHT * (edge(lo) + edge(hi)) + (whole(lo) && whole(hi) ? UNCUT_BONUS : 0);
      if (score > best.score) best = { lo, hi, score };
    }
    if ((sum[p + 1] ?? 0) - (sum[lo] ?? 0) > cap) break;
  }
  // A window reached back over an outage serves the restart and the step after it only (outageStart).
  const filled = filledFrom(model, events, best.lo, best.hi, (lo) => (sum[best.hi] ?? 0) - (sum[lo] ?? 0) <= room);
  return { lo: best.lo, hi: best.hi, serves: back?.until, filled: filled === best.lo ? undefined : filled };
}

/**
 * Where a window of the events lo to hi (exclusive) starts, so the plot is not left empty on the left (windowOf). A
 * window whose events other than timers fall at one instant would stand that instant in the middle of the plot; one
 * that opens on timers (a stale deadline ignored) a few milliseconds before its first other event would leave that
 * stretch empty, too short against the window's other gaps to be cut. Either takes in the payment's events at the
 * instant before, so the idle time and the timers between go into a break and the window's events spread from the
 * left edge; as much of the burst before as the label room `fits`.
 */
function filledFrom(model: FitSource, events: readonly number[], lo: number, hi: number, fits: (lo: number) => boolean): number {
  const loud = (i: number) => !isQuiet(model.decoder.kind(events[i] ?? 0));
  const t = (i: number) => model.timeOf(events[i] ?? 0);
  let first = lo;
  while (first < hi - 1 && !loud(first)) first++;
  const at = t(first);
  let spread = false;
  for (let i = first; i < hi && !spread; i++) spread = loud(i) && t(i) !== at;
  if (spread && t(lo) === at) return lo;
  let before = lo - 1;
  while (before >= 0 && (!loud(before) || t(before) === at)) before--;
  if (before < 0) return lo;
  // The whole burst the instant ends: its gaps short against the idle time the break cuts.
  const idle = t(before + 1) - t(before);
  while (before > 0 && (t(before) - t(before - 1)) * BURST_GAPS < idle && fits(before - 1)) before--;
  return before;
}

/** A busy payment's window (windowOf): its events lo to hi (exclusive) and, when it differs, the start that fills the plot. */
interface Window {
  readonly lo: number;
  readonly hi: number;
  readonly serves?: number | undefined;
  readonly filled?: number | undefined;
}

/** A gap is inside a burst when this many of it fit in the idle time before the window (filledFrom). */
const BURST_GAPS = 4;

/** How many plots of label room a window may reach back over an outage (windowOf). */
const OUTAGE_ROOMS = 2;

/**
 * When the playhead's event (index p of `events`) is the payment's first at or after a node's restart, or the next,
 * the index of the payment's last event before that node went down, and of the payment's event the window serves up
 * to (the one after the step after the restart); else null. The playhead's time `atNs` may be the restart itself.
 */
function outageStart(model: FitSource, events: readonly number[], p: number, atNs: number | undefined): { before: number; until: number } | null {
  const at = atNs ?? model.timeOf(events[p] ?? 0);
  for (const c of model.crashes ?? []) {
    const down = model.timeOf(c.start);
    const up = model.timeOf(c.end);
    const k = events.findIndex((s) => model.timeOf(s) >= up);
    if (k < 0 || at < up || p > k + 1) continue;
    let before = -1;
    for (let i = 0; i < events.length && model.timeOf(events[i] ?? 0) < down; i++) before = i;
    if (before >= 0) return { before, until: k + 2 };
  }
  return null;
}

/**
 * The view of a selected payment, as playback and links open it: the whole
 * payment (wholeFit) when its labels fit the plot, else the window of it
 * around the playhead (windowOf), on the same axis rules, with the rest of
 * the payment counted in the edge notes. The playhead is always in view.
 * The window says which playhead times it serves, so the next is fitted
 * only when the playhead leaves it.
 */
export function paymentFit(model: FitSource, events: readonly number[], plotPx: number, atNs?: number): ViewFit | null {
  const w = windowOf(model, events, plotPx, atNs);
  if (w === null) return wholeFit(model, events, plotPx, atNs);
  const fit = (win: Window) => playheadFit((head) => windowRange(model, events, plotPx, win, atNs, head), atNs);
  if (w.filled === undefined) return fit(w);
  // The window reached back so the plot is not empty on the left (filledFrom), unless the payment goes on past both
  // ends of the window as chosen, which stands the playhead's step where a step opened inside a payment reads best,
  // and the one reached back does not.
  const filled = fit({ ...w, lo: w.filled, filled: undefined });
  if (atNs === undefined || filled === null || w.hi >= events.length || placed(filled, atNs)) return filled;
  const own = fit(w);
  return own !== null && placed(own, atNs) ? own : filled;
}

/** Where in the plot a step opened in a busy payment's window reads best, as a share of its width. */
const PLACED_FROM = 0.35;
const PLACED_TO = 0.75;

/** Whether the viewport fitted to `fit` stands time t between PLACED_FROM and PLACED_TO of its width. */
function placed(fit: ViewFit, t: number): boolean {
  const w = fittedWindow(fit.from, fit.to);
  const x = (fit.warp.u(t) - w.t0) / (w.t1 - w.t0);
  return x >= PLACED_FROM && x <= PLACED_TO;
}

/** The view of the window `w` of a busy payment (paymentFit), its range taken out to `head` when given. */
function windowRange(model: FitSource, events: readonly number[], plotPx: number, w: Window, atNs: number | undefined, head: number | undefined): ViewFit | null {
  const part = events.slice(w.lo, w.hi);
  const first = part[0];
  const last = part.at(-1);
  if (first === undefined || last === undefined) return null;
  const next = events[w.hi];
  const since = w.lo === 0 ? -Infinity : model.timeOf(first);
  const served = w.serves === undefined ? undefined : events[w.serves];
  const until = Math.min(next === undefined ? Infinity : model.timeOf(next), served === undefined ? Infinity : model.timeOf(served));
  // The playhead between the window's last event and the next one (another payment's event) stays in view.
  const a = Math.min(model.timeOf(first), head ?? Infinity);
  const b = atNs !== undefined && atNs >= a && atNs < until ? Math.max(model.timeOf(last), atNs) : model.timeOf(last);
  const extra = atNs !== undefined && atNs >= a && atNs <= b ? [atNs] : [];
  // A window of timers alone (the deadlines after a payment's last message) keeps the stretches between them: folded,
  // the window would be the playhead's instant and one break, with no round time on its ruler.
  const busy = part.some((s) => !isQuiet(model.decoder.kind(s)));
  const warp = warpFor(model, part, plotPx, { extra, weights: weightsOf(model, part), foldTimers: busy, pad: PAYMENT_PAD });
  // The room after the window's last event, for the labels of the messages sent at its end, may reach past the next
  // event of the payment, which is not drawn but counted in the edge note: a window that ends as the switch sends two
  // messages at once (StatusReply and DebitCommit) would otherwise end a few pixels after them, with no room for
  // either label.
  const end = Math.max(b, roomAfter(model, part, warp, a, b, plotPx));
  return widen({ ...rangeOf(warp, a, end, PAYMENT_PAD), window: { first, last, since, until } }, head);
}

/**
 * The view of a freeze-frame: its chain (`chain`, seqs in order) from the
 * first step to the last. Long gaps between the payment's events there
 * (`events`; the chain's own when absent) are compressed into breaks, and
 * so are stretches that hold none of the chain's events: a break holds idle
 * time and the payment's events off the chain only. Each segment is as wide
 * as the chain events it holds ask, so steps close in time spread over the
 * plot.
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
  // Only the chain keeps a stretch open: a stretch with the payment's events off the chain alone goes behind one break
  // with the idle time either side, so the chain's stretches get the width and the frame shows no fragments of the
  // payment beside it; the break's note counts the events it holds.
  const warp = warpFor(model, all, plotPx, { weights: weightsOf(model, chain), minStretchPx: 0, pxPerBreak: CHAIN_PX_PER_BREAK, pad: whole ? 0 : FIT_PAD, content: chain });
  const fit = rangeOf(warp, model.timeOf(first), model.timeOf(last), whole ? 0 : FIT_PAD);
  if (!whole) return fit;
  // The last step is the violation, its badges around its diamond: on a phone they keep a badge's room to its right.
  return { ...fit, to: fit.to + ((fit.to - fit.from) * CHAIN_END_PX) / Math.max(1, plotPx - CHAIN_END_PX) };
}
