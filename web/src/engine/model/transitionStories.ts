import { EventKind, NodeID } from "../../gen/constants.ts";
import type { StoryInfo } from "../../fixtures/catalog.ts";
import { BinaryTraceDecoder, type TraceDecoder } from "../trace/decoder.ts";

/** Where a bundled story takes one switch transition. */
export interface TransitionStory {
  readonly story: StoryInfo;
  readonly txn: bigint;
  /** The Transition event. */
  readonly seq: number;
  /** Where to start playing: the transaction's previous switch transition, or its first event. */
  readonly from: number;
}

export const transitionKey = (from: number, to: number): string => `${String(from)}>${String(to)}`;

interface Found {
  readonly at: TransitionStory;
  /**
   * Lower is better: a clean run before one with a bug injected, since a
   * normal transition is best shown without one; then the story's own
   * transaction before another.
   */
  readonly rank: number;
}

/** The switch transitions of one trace, the first per (from, to) for each transaction. */
function scan(story: StoryInfo, d: TraceDecoder, into: Map<string, Found>): void {
  const lastSwitch = new Map<bigint, number>();
  const firstSeen = new Map<bigint, number>();
  for (let seq = 1; seq <= d.length; seq++) {
    const kind = d.kind(seq);
    if (kind !== EventKind.EvTransition && kind !== EventKind.EvSend && kind !== EventKind.EvDeliver) continue;
    const txn = d.txn(seq);
    if (txn === 0n) continue;
    if (!firstSeen.has(txn)) firstSeen.set(txn, seq);
    if (kind !== EventKind.EvTransition || d.node(seq) !== NodeID.NodeSwitch) continue;
    const key = transitionKey(d.stateFrom(seq), d.stateTo(seq));
    const rank = (story.mutations.length > 0 ? 2 : 0) + (txn === story.focusTxn ? 0 : 1);
    const from = lastSwitch.get(txn) ?? firstSeen.get(txn) ?? seq;
    lastSwitch.set(txn, seq);
    const have = into.get(key);
    if (have === undefined || rank < have.rank) into.set(key, { at: { story, txn, seq, from }, rank });
  }
}

/**
 * Finds, for each switch transition, a bundled story that takes it: by
 * preference a run without an injected bug, then one whose own transaction
 * takes it, else the first story in catalogue order. The traces are the recorded simulator output, so this
 * reads what happened rather than deciding anything.
 */
export async function transitionStories(
  stories: readonly StoryInfo[],
  load: (story: StoryInfo) => Promise<ArrayBuffer>,
): Promise<Map<string, TransitionStory>> {
  const found = new Map<string, Found>();
  for (const story of stories) {
    scan(story, new BinaryTraceDecoder(await load(story)), found);
  }
  return new Map([...found].map(([k, v]) => [k, v.at]));
}
