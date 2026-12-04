import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { EventKind, PSPState, SwitchState } from "../gen/constants.ts";
import { mutationBits } from "../engine/sim/params.ts";
import { CheckpointIndex } from "../engine/state/checkpoints.ts";
import { summarizeLedger } from "../engine/state/replay.ts";
import { BinaryTraceDecoder } from "../engine/trace/decoder.ts";
import { STORIES, storyUrl, type StoryId, type StoryInfo } from "./catalog.ts";

// The bundled stories were encoded by the Go trace recorder
// (scripts/record-fixtures.sh). These tests decode them with the TypeScript
// decoder and compare with what the Go CLI reported for the same runs.

function bytes(story: StoryInfo): Buffer {
  return readFileSync(fileURLToPath(storyUrl(story)));
}

function decode(story: StoryInfo): BinaryTraceDecoder {
  const b = bytes(story);
  return new BinaryTraceDecoder(new Uint8Array(b).buffer);
}

function story(id: StoryId): StoryInfo {
  const s = STORIES.find((x) => x.id === id);
  if (s === undefined) throw new Error(id);
  return s;
}

function finalState(s: StoryInfo) {
  const d = decode(s);
  return new CheckpointIndex(d, 4096).stateAt(d.length);
}

describe("recorded stories", () => {
  it("has the five focused stories in order", () => {
    expect(STORIES.map((s) => s.id)).toEqual(["clean", "timeout", "already-credited", "recovery", "bug"]);
  });

  it.each(STORIES)("$file has the SHA-256 the Go CLI reported", (s) => {
    expect(createHash("sha256").update(bytes(s)).digest("hex")).toBe(s.recorded.traceSha256);
  });

  it.each(STORIES)("$file decodes to the run the Go CLI reported", (s) => {
    const d = decode(s);
    expect(d.header.seed).toBe(s.seed);
    expect(d.header.mutationBits).toBe(mutationBits(s.mutations));
    expect(d.length).toBe(s.recorded.events);
    expect(d.kind(d.length)).toBe(EventKind.EvEnd);
    // The End record carries the final state hash in its account field.
    expect(`0x${d.account(d.length).toString(16).padStart(16, "0")}`).toBe(s.recorded.stateHash);
    for (let i = 1; i <= d.length; i++) {
      expect(d.causeSeq(i)).toBeLessThan(i);
    }
  });

  it("the clean payment completes at the switch and the PSP and conserves money", () => {
    const s = story("clean");
    const state = finalState(s);
    const t = state.txns.get(s.focusTxn);
    expect(t?.switchState).toBe(SwitchState.SwitchCompleted);
    expect(t?.pspState).toBe(PSPState.PSPCompleted);
    const l = summarizeLedger(state);
    expect(l.trialBalance).toBe(0n);
    expect(state.violations).toEqual([]);
  });

  it("the timeout story ends REVERSED at the switch and the PSP", () => {
    const s = story("timeout");
    const state = finalState(s);
    const t = state.txns.get(s.focusTxn);
    expect(t?.switchState).toBe(SwitchState.SwitchReversed);
    expect(t?.pspState).toBe(PSPState.PSPReversed);
    expect(t?.postings.credit).toBe(0);
    expect(t?.postings.void).toBeGreaterThan(0);
    expect(state.violations).toEqual([]);
  });

  it("the bug story stops on the violation the Go checker reported", () => {
    const s = story("bug");
    const want = s.recorded.violation;
    if (want === null) throw new Error("bug story without a violation");
    const d = decode(s);
    const state = finalState(s);
    expect(state.violations).toHaveLength(1);
    const v = state.violations[0];
    expect(v?.invariant).toBe(want.invariantId);
    expect(v?.txn).toBe(s.focusTxn);
    expect(d.causeSeq(v?.seq ?? 0)).toBe(want.seq);
  });
});
