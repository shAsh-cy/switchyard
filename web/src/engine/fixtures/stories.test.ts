import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { STORIES, storyUrl } from "../../fixtures/catalog.ts";
import { EventKind, InvariantID, NodeID, PSPState, SwitchState } from "../../gen/constants.ts";
import type { TraceDecoder } from "../trace/decoder.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import { CheckpointIndex } from "../state/checkpoints.ts";
import { summarizeLedger } from "../state/replay.ts";
import { mutationBits } from "../sim/params.ts";
import { SYNTHETIC_PARAMS, benchmarkTrace, cleanStory, m05Story, timeoutStory } from "./stories.ts";

const builders = { clean: cleanStory, timeout: timeoutStory, m05: m05Story };
type SyntheticId = keyof typeof builders;
const ids = Object.keys(builders) as SyntheticId[];

function finalState(id: SyntheticId) {
  const d = new BinaryTraceDecoder(builders[id](SYNTHETIC_PARAMS[id]));
  return { d, state: new CheckpointIndex(d, 16).stateAt(d.length) };
}

describe("synthetic stories", () => {
  it.each(ids)("%s carries its seed and mutations in the header and ends with End", (id) => {
    const p = SYNTHETIC_PARAMS[id];
    const d = new BinaryTraceDecoder(builders[id](p));
    expect(d.header.seed).toBe(p.seed);
    expect(d.header.mutationBits).toBe(mutationBits(p.mutations));
    expect(d.kind(d.length)).toBe(EventKind.EvEnd);
    for (let i = 1; i <= d.length; i++) {
      expect(d.causeSeq(i)).toBeLessThan(i);
      if (i > 1) expect(d.timeNs(i)).toBeGreaterThanOrEqual(d.timeNs(i - 1));
    }
  });

  it("clean payment completes at the switch and the PSP and conserves money", () => {
    const { state } = finalState("clean");
    const t = state.txns.get(1n);
    expect(t?.switchState).toBe(SwitchState.SwitchCompleted);
    expect(t?.pspState).toBe(PSPState.PSPCompleted);
    const l = summarizeLedger(state);
    expect(l.trialBalance).toBe(0n);
    expect(l.customerDrift).toBe(0n);
    expect(l.settlementGap).toBe(0n);
    expect(state.violations).toEqual([]);
  });

  it("timeout story reverses through cancel and void with a tombstone", () => {
    const { state } = finalState("timeout");
    const t = state.txns.get(1n);
    expect(t?.switchState).toBe(SwitchState.SwitchReversed);
    expect(t?.pspState).toBe(PSPState.PSPReversed);
    expect(t?.creditState).toBe(34);
    expect(t?.postings.credit).toBe(0);
    expect(t?.postings.void).toBeGreaterThan(0);
    const l = summarizeLedger(state);
    expect(l.customerDrift).toBe(0n);
    expect(l.settlementGap).toBe(0n);
  });

  it("M05 story ends on an I3 violation after a credit that follows the void", () => {
    const { d, state } = finalState("m05");
    expect(state.violations).toHaveLength(1);
    const v = state.violations[0];
    expect(v?.invariant).toBe(InvariantID.InvI3);
    expect(v?.amount).toBe(50_000n);
    const t = state.txns.get(1n);
    expect(t?.postings.void).toBeGreaterThan(0);
    expect(t?.postings.credit).toBeGreaterThan(t?.postings.void ?? Infinity);
    expect(d.causeSeq(v?.seq ?? 0)).toBe(t?.postings.credit);
    const l = summarizeLedger(state);
    expect(l.customerDrift).toBe(50_000n);
    expect(l.trialBalance).toBe(0n);
  });

  it("benchmark trace scales to 100,000 events", () => {
    const d = new BinaryTraceDecoder(benchmarkTrace(2800));
    expect(d.length).toBeGreaterThanOrEqual(100_000);
  });
});

/** An actor by its part: client, PSP, switch, or a bank, whichever bank it is. */
function part(node: number): string {
  return node >= NodeID.FirstBank ? "bank" : String(node);
}

/**
 * What a step of the protocol looks like in a trace, without its numbers: who
 * sends which message to whom, who moves from which state to which, who posts
 * which step, and which timer fires where.
 */
function shapes(d: TraceDecoder): Set<string> {
  const out = new Set<string>();
  for (let s = 1; s <= d.length; s++) {
    const k = d.kind(s);
    if (k === EventKind.EvSend) out.add(`send ${part(d.node(s))}>${part(d.peer(s))} msg ${String(d.msg(s))}`);
    else if (k === EventKind.EvTransition) out.add(`transition ${part(d.node(s))} ${String(d.stateFrom(s))}>${String(d.stateTo(s))}`);
    else if (k === EventKind.EvPosting && d.txn(s) !== 0n) out.add(`posting ${part(d.node(s))} msg ${String(d.msg(s))}`);
    else if (k === EventKind.EvTimer) out.add(`timer ${part(d.node(s))} ${String(d.result(s))}`);
  }
  return out;
}

describe("the scripted payments, checked against the simulator", () => {
  // The scripts (payment.ts) are test fixtures: every step they write must be one the simulator records in the
  // bundled stories (scripts/record-fixtures.sh), so a script cannot drift from the protocol unnoticed.
  const recorded = new Set<string>();
  for (const story of STORIES) {
    const d = new BinaryTraceDecoder(new Uint8Array(readFileSync(fileURLToPath(storyUrl(story)))).buffer);
    for (const x of shapes(d)) recorded.add(x);
  }

  it.each(ids)("%s takes only steps the simulator takes", (id) => {
    const scripted = [...shapes(new BinaryTraceDecoder(builders[id](SYNTHETIC_PARAMS[id])))];
    expect(scripted.length).toBeGreaterThan(10);
    expect(scripted.filter((x) => !recorded.has(x))).toEqual([]);
  });
});
