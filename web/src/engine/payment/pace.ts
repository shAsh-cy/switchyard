import type { Caption } from "../narration/narrate.ts";
import type { Pace } from "../playback/controller.ts";

/** A whole story plays in at most this long at speed 1, from its first step to its last. */
export const STORY_BUDGET_MS = 18_000;
/** The longest a step is shown at speed 1, for a short story the budget leaves room in. */
export const STEP_MS = 1_200;
/** A step whose caption repeats an earlier one but for its numbers (a retry, another loss) passes faster. */
export const REPEAT_WEIGHT = 0.4;
/** An outcome or a violation stays longer. */
export const OUTCOME_WEIGHT = 2;

/** A caption with its numbers taken out, so "for the 3rd time" and "for the 4th time" read the same. */
export function captionForm(text: string): string {
  return text.replace(/\d[\d,.]*(st|nd|rd|th)?/g, "#");
}

/**
 * How story playback walks a payment: a stop at every story step, each for
 * a time weighted by what the step adds (a new step 1, a repeat
 * REPEAT_WEIGHT, an outcome or a violation OUTCOME_WEIGHT) and scaled so the
 * story fits STORY_BUDGET_MS, but no step lasts longer than STEP_MS times
 * its weight. The last stop's time is never waited: playback ends there.
 */
export function storyPace(captions: readonly Caption[]): Pace {
  const seen = new Set<string>();
  const weights = captions.map((c) => {
    if (c.tone === "outcome" || c.tone === "violation") return OUTCOME_WEIGHT;
    const form = captionForm(c.text);
    if (seen.has(form)) return REPEAT_WEIGHT;
    seen.add(form);
    return 1;
  });
  const waited = weights.slice(0, -1).reduce((a, w) => a + w, 0);
  const unit = waited === 0 ? STEP_MS : Math.min(STEP_MS, STORY_BUDGET_MS / waited);
  return { seqs: captions.map((c) => c.seq), dwellMs: weights.map((w) => w * unit) };
}
