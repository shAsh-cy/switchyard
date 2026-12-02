import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { EventKind, InvariantID, PSPState, SwitchState } from "../../gen/constants.ts";
import { STORIES, storyUrl, type StoryInfo } from "../../fixtures/catalog.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import { CheckpointIndex } from "../state/checkpoints.ts";
import { summarizeLedger } from "../state/replay.ts";
import { mutationBits } from "../sim/params.ts";
import { benchmarkTrace, cleanStory, m05Story, timeoutStory } from "./stories.ts";

function committed(story: StoryInfo): ArrayBuffer {
  const b = readFileSync(fileURLToPath(storyUrl(story)));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
}

const builders = { clean: cleanStory, timeout: timeoutStory, m05: m05Story };

function finalState(story: StoryInfo) {
  const d = new BinaryTraceDecoder(committed(story));
  return { d, state: new CheckpointIndex(d, 16).stateAt(d.length) };
}

function story(id: StoryInfo["id"]): StoryInfo {
  const s = STORIES.find((x) => x.id === id);
  if (s === undefined) throw new Error(id);
  return s;
}

describe("synthetic fixtures", () => {
  it.each(STORIES)("$file matches its generator byte for byte", (s) => {
    expect(new Uint8Array(builders[s.id](s))).toEqual(new Uint8Array(committed(s)));
  });

  it.each(STORIES)("$file carries its seed and mutations in the header and ends with End", (s) => {
    const d = new BinaryTraceDecoder(committed(s));
    expect(d.header.seed).toBe(s.seed);
    expect(d.header.mutationBits).toBe(mutationBits(s.mutations));
    expect(d.kind(d.length)).toBe(EventKind.EvEnd);
    for (let i = 1; i <= d.length; i++) {
      expect(d.causeSeq(i)).toBeLessThan(i);
      if (i > 1) expect(d.timeNs(i)).toBeGreaterThanOrEqual(d.timeNs(i - 1));
    }
  });

  it("clean payment completes at the switch and the PSP and conserves money", () => {
    const { state } = finalState(story("clean"));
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
    const { state } = finalState(story("timeout"));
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
    const { d, state } = finalState(story("m05"));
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
