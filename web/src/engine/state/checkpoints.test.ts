import { describe, expect, it } from "vitest";
import { benchmarkTrace } from "../fixtures/stories.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import { CheckpointIndex } from "./checkpoints.ts";
import { ReplayState, summarizeLedger } from "./replay.ts";

const d = new BinaryTraceDecoder(benchmarkTrace(60));

function sequential(seq: number): ReplayState {
  const s = new ReplayState();
  for (let i = 1; i <= seq; i++) s.apply(d, i);
  return s;
}

describe("CheckpointIndex", () => {
  it("stores one checkpoint per interval plus the empty state", () => {
    const idx = new CheckpointIndex(d, 100);
    expect(idx.count).toBe(1 + Math.floor(d.length / 100));
  });

  it("returns the same state as replaying from the start, at every seq", () => {
    const idx = new CheckpointIndex(d, 37);
    for (let seq = 0; seq <= d.length; seq += 7) {
      expect(idx.stateAt(seq)).toEqual(sequential(seq));
    }
    expect(idx.stateAt(d.length)).toEqual(sequential(d.length));
  });

  it("replays fewer than one interval of events per seek", () => {
    const idx = new CheckpointIndex(d, 64);
    for (const seq of [1, 63, 64, 65, 1000, d.length]) {
      const before = idx.replayed;
      idx.stateAt(seq);
      expect(idx.replayed - before).toBeLessThan(64);
    }
  });

  it("returns independent copies", () => {
    const idx = new CheckpointIndex(d, 50);
    const a = idx.stateAt(500);
    a.balances.clear();
    expect(idx.stateAt(500).balances.size).toBeGreaterThan(0);
  });

  it("clamps out-of-range seeks", () => {
    const idx = new CheckpointIndex(d, 50);
    expect(idx.stateAt(-5).seq).toBe(0);
    expect(idx.stateAt(d.length + 10).seq).toBe(d.length);
  });

  it("keeps every bank's trial balance at zero through the trace", () => {
    const idx = new CheckpointIndex(d, 128);
    for (let seq = 0; seq <= d.length; seq += 101) {
      expect(summarizeLedger(idx.stateAt(seq)).trialBalance).toBe(0n);
    }
  });

  it("rejects a non-positive interval", () => {
    expect(() => new CheckpointIndex(d, 0)).toThrow(RangeError);
  });
});
