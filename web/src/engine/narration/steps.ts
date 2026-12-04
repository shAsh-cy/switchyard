import { describeEvent } from "../model/describe.ts";
import type { TraceDecoder } from "../trace/decoder.ts";
import type { Caption, CaptionTone } from "./narrate.ts";

/** One numbered step of a violation freeze-frame. */
export interface FreezeStep {
  /** 1-based, in event order; the same number is drawn on the timeline. */
  readonly n: number;
  readonly seq: number;
  readonly text: string;
  readonly tone: CaptionTone;
}

export const MAX_STEPS = 7;

/**
 * The numbered steps that lead to a violation: the events its explanation
 * cites, then the newest events on its causal chain that have a caption, up
 * to `max` in all, in event order. Each step is worded by its caption, or
 * described plainly when it has none.
 */
export function freezeSteps(
  d: TraceDecoder,
  captions: readonly Caption[],
  chain: readonly number[],
  cites: readonly number[],
  max: number = MAX_STEPS,
): FreezeStep[] {
  const bySeq = new Map(captions.map((c) => [c.seq, c]));
  const chosen = new Set(cites.filter((s) => s >= 1 && s <= d.length).slice(-max));
  const newestFirst = [...chain].sort((a, b) => b - a);
  for (const s of newestFirst) {
    if (chosen.size >= max) break;
    if (bySeq.has(s)) chosen.add(s);
  }
  return [...chosen]
    .sort((a, b) => a - b)
    .map((seq, i) => {
      const c = bySeq.get(seq);
      return { n: i + 1, seq, text: c?.text ?? sentence(describeEvent(d, seq)), tone: c?.tone ?? "info" };
    });
}

function sentence(s: string): string {
  return `${s.charAt(0).toUpperCase()}${s.slice(1)}.`;
}
