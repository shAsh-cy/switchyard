import { EventKind } from "../../gen/constants.ts";
import { describeEvent } from "../model/describe.ts";
import type { TraceDecoder } from "../trace/decoder.ts";
import { AFTER_OUTAGE, type Caption, type CaptionTone } from "../payment/captions.ts";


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
  const sorted = [...chosen].sort((a, b) => a - b);
  const first = sorted[0] ?? 0;
  return sorted.map((seq, i) => {
    const c = bySeq.get(seq);
    const text = c?.text ?? sentence(describeEvent(d, seq));
    return { n: i + 1, seq, text: restartShown(d, first, seq) ? text : text.replace(AFTER_OUTAGE, ""), tone: c?.tone ?? "info" };
  });
}

/**
 * Whether the freeze-frame draws the restart of the node of the step at `seq`: it fits its steps, from the first
 * (`first`) to the last, so a node that came back before the first step has no outage on it. A step's caption names
 * the outage ("bank2, back after its outage, answers") only where the diagram draws it.
 */
function restartShown(d: TraceDecoder, first: number, seq: number): boolean {
  const node = d.node(seq);
  for (let s = first; s < seq; s++) if (d.kind(s) === EventKind.EvRestart && d.node(s) === node) return true;
  return false;
}

function sentence(s: string): string {
  return `${s.charAt(0).toUpperCase()}${s.slice(1)}.`;
}
