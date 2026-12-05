/** A payment's story step in effect at the playhead: its 0-based index (-1 before the first) and the number of steps. */
export interface StoryStep {
  readonly index: number;
  readonly count: number;
}

/**
 * The recorder's one position readout: the story step and the event at the
 * playhead, "step 2 of 30, event 8", or "event 8 of 273" without a payment
 * (or for a payment without steps).
 */
export function positionText(seq: number, length: number, step: StoryStep | null): string {
  if (step === null || step.count === 0) return `event ${String(seq)} of ${String(length)}`;
  const at = step.index < 0 ? `before step 1 of ${String(step.count)}` : `step ${String(step.index + 1)} of ${String(step.count)}`;
  return `${at}, event ${String(seq)}`;
}

/** Steps a phone's story list shows around the current one: FLOW_BEFORE before it, FLOW_STEPS in all. */
const FLOW_BEFORE = 2;
export const FLOW_STEPS = 8;

/** The steps [from, to) a phone's story list shows around step `current` (-1 before the first) of `count`. */
export function flowWindow(current: number, count: number): [number, number] {
  const from = Math.max(0, Math.min(count - FLOW_STEPS, current - FLOW_BEFORE));
  return [from, Math.min(count, from + FLOW_STEPS)];
}
