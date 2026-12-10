/** A payment's story step in effect at the playhead: its 0-based index (-1 before the first) and the number of steps. */
export interface StoryStep {
  readonly index: number;
  readonly count: number;
}

/** One place in the run as the recorder numbers it. */
export interface Numbering {
  /** The story step's number (1-based), 0 before the first step, or null without a payment or steps. */
  readonly step: number | null;
  /** The number of story steps, 0 without them. */
  readonly steps: number;
  /** "event 78". */
  readonly event: string;
}

/**
 * The recorder's one numbering of a place in the run. The position readout,
 * the inspector's heading, and the freeze card's step links all word their
 * numbers from it, so the step and the event they name never disagree
 * (design review 10, J4; review 9, H7).
 */
export function numbering(seq: number, step: StoryStep | null): Numbering {
  const event = `event ${String(seq)}`;
  if (step === null || step.count === 0) return { step: null, steps: 0, event };
  return { step: Math.max(0, step.index + 1), steps: step.count, event };
}

/** An event by its number, "event 78": the freeze card's step links. */
export function eventName(seq: number): string {
  return numbering(seq, null).event;
}

/**
 * The position readout under the timeline: "step 60 of 74, event 78" for a
 * payment with story steps ("before step 1 of 74, event 3" ahead of the
 * first), or "event 78 of 273" without one.
 */
export function positionText(seq: number, length: number, step: StoryStep | null): string {
  const n = numbering(seq, step);
  if (n.step === null || step === null) return `${n.event} of ${String(length)}`;
  return `${stepCounter(step)}, ${n.event}`;
}

/** The caption's step counter, in the readout's numbering: "step 60 of 74", or "before step 1 of 74". */
export function stepCounter(step: StoryStep): string {
  const n = numbering(0, step);
  const of = ` of ${String(n.steps)}`;
  if (n.step === null) return "";
  return n.step === 0 ? `before step 1${of}` : `step ${String(n.step)}${of}`;
}

/** The inspector's heading: "after step 60, event 78", or "after event 78" without story steps. */
export function afterText(seq: number, step: StoryStep | null): string {
  const n = numbering(seq, step);
  if (n.step === null) return `after ${n.event}`;
  return n.step === 0 ? `after ${n.event}, before step 1` : `after step ${String(n.step)}, ${n.event}`;
}

/** The event at the playhead, "event 8 of 49": the position readout's tooltip. */
export function eventText(seq: number, length: number): string {
  return `${eventName(seq)} of ${String(length)}`;
}

/** The story step in effect at event `seq`, given the events of a payment's steps in order (index -1 before the first). */
export function stepAt(steps: readonly number[], seq: number): StoryStep {
  let lo = 0;
  let hi = steps.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((steps[mid] ?? 0) <= seq) lo = mid + 1;
    else hi = mid;
  }
  return { index: lo - 1, count: steps.length };
}

/** Steps a phone's story list shows around the current one: FLOW_BEFORE before it, FLOW_STEPS in all. */
const FLOW_BEFORE = 2;
export const FLOW_STEPS = 8;

/** The steps [from, to) a phone's story list shows around step `current` (-1 before the first) of `count`. */
export function flowWindow(current: number, count: number): [number, number] {
  const from = Math.max(0, Math.min(count - FLOW_STEPS, current - FLOW_BEFORE));
  return [from, Math.min(count, from + FLOW_STEPS)];
}

/** The story step the caption narrates at `position`: the last step's event at or before it, or null. */
export function narratedAt(steps: readonly number[], position: number): number | null {
  let lo = 0;
  let hi = steps.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((steps[mid] ?? 0) <= position) lo = mid + 1;
    else hi = mid;
  }
  return lo === 0 ? null : (steps[lo - 1] ?? null);
}
