/** A payment's story step in effect at the playhead: its 0-based index (-1 before the first) and the number of steps. */
export interface StoryStep {
  readonly index: number;
  readonly count: number;
}

/**
 * The recorder's one position readout: the payment's story step at the
 * playhead, "step 2 of 30", or "event 8 of 273" without a payment (or for a
 * payment without steps). The event number is in the readout's tooltip
 * (eventText) and the event table, and the caption has no counter of its
 * own, so the recorder never shows two positions that disagree (design
 * review 9, H7).
 */
export function positionText(seq: number, length: number, step: StoryStep | null): string {
  if (step === null || step.count === 0) return eventText(seq, length);
  const count = String(step.count);
  return step.index < 0 ? `before step 1 of ${count}` : `step ${String(step.index + 1)} of ${count}`;
}

/** The event at the playhead, "event 8 of 49": the position readout's tooltip. */
export function eventText(seq: number, length: number): string {
  return `event ${String(seq)} of ${String(length)}`;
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
