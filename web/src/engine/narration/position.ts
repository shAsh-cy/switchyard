/** A payment's story step in effect at the playhead: its 0-based index (-1 before the first) and the number of steps. */
export interface StoryStep {
  readonly index: number;
  readonly count: number;
}

/**
 * The recorder's one position readout: the event at the playhead and the
 * payment's story step, "event 8 of 49, story step 2 of 30", or "event 8 of
 * 273" without a payment (or for a payment without steps). One word per
 * concept: the transport moves by events, the story by story steps, and the
 * freeze-frame numbers its steps 1 to N (design review 8, finding 10).
 */
export function positionText(seq: number, length: number, step: StoryStep | null): string {
  const event = `event ${String(seq)} of ${String(length)}`;
  if (step === null || step.count === 0) return event;
  const count = String(step.count);
  return step.index < 0 ? `${event}, before story step 1 of ${count}` : `${event}, story step ${String(step.index + 1)} of ${count}`;
}

/** Steps a phone's story list shows around the current one: FLOW_BEFORE before it, FLOW_STEPS in all. */
const FLOW_BEFORE = 2;
export const FLOW_STEPS = 8;

/** The steps [from, to) a phone's story list shows around step `current` (-1 before the first) of `count`. */
export function flowWindow(current: number, count: number): [number, number] {
  const from = Math.max(0, Math.min(count - FLOW_STEPS, current - FLOW_BEFORE));
  return [from, Math.min(count, from + FLOW_STEPS)];
}
