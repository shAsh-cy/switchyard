import { EventKind } from "../../gen/constants.ts";
import type { TraceDecoder } from "../trace/decoder.ts";
import { paymentFit, readableSpan } from "./viewport.ts";

/** What defaultFit reads: event kinds and times. TimelineModel provides both. */
export interface FitSource {
  readonly decoder: Pick<TraceDecoder, "kind">;
  timeOf(seq: number): number;
}

/** Events that carry a label on the timeline: a message sent, a state change, a violation. */
function isMark(kind: number): boolean {
  return kind === EventKind.EvSend || kind === EventKind.EvTransition || kind === EventKind.EvViolation;
}

function isIdle(kind: number): boolean {
  return kind === EventKind.EvTimer || kind === EventKind.EvIgnored;
}

/**
 * The legible span of the payment's events from `from` to `to` (seqs), as
 * times: the whole stretch when it reads, else as much of it from `from` as
 * readableSpan allows.
 */
function spanFrom(model: FitSource, events: readonly number[], from: number, to: number, plotPx: number): [number, number] {
  const marks: number[] = [];
  for (const s of events) {
    if (s >= from && s <= to && isMark(model.decoder.kind(s))) marks.push(model.timeOf(s));
  }
  const start = model.timeOf(from);
  const end = model.timeOf(to);
  const span = readableSpan(marks, plotPx);
  if (span === null) return [start, end];
  // The whole stretch reads: end on its last event, a delivery or a posting after the last mark.
  if (span[1] >= (marks.at(-1) ?? end)) return [start, Math.max(end, span[1])];
  return [start, span[1]];
}

/**
 * The whole payment, from its first event to its last that is not trailing
 * idle time (see paymentFit), however dense: what "Fit the payment" shows.
 * Null for a payment without events.
 */
export function wholeFit(model: FitSource, events: readonly number[]): [number, number] | null {
  const range = paymentFit(events, (s) => isIdle(model.decoder.kind(s)));
  return range === null ? null : [model.timeOf(range.from), model.timeOf(range.to)];
}

/**
 * The time range a selected payment opens on, for a plot `plotPx` wide:
 * the whole payment (without trailing idle deadlines, see paymentFit) when
 * it can be drawn legibly, else its opening, as long as readableSpan allows.
 * When the playhead (`atSeq`, for a link to a later event) lies beyond that
 * opening, the range starts instead at the payment's last labelled event at
 * or before the playhead, so it opens among its neighbours rather than in
 * a long empty stretch. Null for a payment without events.
 */
export function defaultFit(model: FitSource, events: readonly number[], plotPx: number, atSeq = 0): [number, number] | null {
  const range = paymentFit(events, (s) => isIdle(model.decoder.kind(s)));
  if (range === null) return null;
  const opening = spanFrom(model, events, range.from, range.to, plotPx);
  if (atSeq < 1 || model.timeOf(Math.min(atSeq, range.to)) <= opening[1]) return opening;
  let from = range.from;
  for (const s of events) {
    if (s > atSeq || s > range.to) break;
    if (isMark(model.decoder.kind(s))) from = s;
  }
  return spanFrom(model, events, from, range.to, plotPx);
}
