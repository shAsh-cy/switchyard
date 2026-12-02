import { describe, expect, it } from "vitest";
import { STORIES } from "../../fixtures/catalog.ts";
import { m05Story } from "../fixtures/stories.ts";
import { CheckpointIndex } from "../state/checkpoints.ts";
import { TraceIndex } from "../state/traceIndex.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import { describeEvent } from "./describe.ts";
import { explainViolation } from "./explain.ts";
import { formatDelta, formatPaise, formatTimeNs } from "./units.ts";

describe("explainViolation", () => {
  it("explains the M05 late credit in plain language", () => {
    const story = STORIES.find((s) => s.id === "m05");
    if (story === undefined) throw new Error("m05");
    const d = new BinaryTraceDecoder(m05Story(story));
    const index = new TraceIndex(d);
    const seq = index.violations[0] ?? 0;
    const state = new CheckpointIndex(d, 32).stateAt(seq);
    const v = state.violations[0];
    if (v === undefined) throw new Error("no violation");
    const e = explainViolation(v, state, index);
    expect(e.headline).toBe("Credit applied after the debit was voided: 500.00 INR created (I3)");
    expect(e.detail).toMatch(/without recording a CREDIT_CANCELLED tombstone/);
    expect(e.rule).toMatch(/ever both credited and voided/);
    expect(describeEvent(d, seq)).toBe("violation of I3 atomicity at bank2, txn 1");
  });
});

describe("units", () => {
  it("formats paise and deltas", () => {
    expect(formatPaise(50_000n)).toBe("500.00");
    expect(formatPaise(123_456_789n)).toBe("1,234,567.89");
    expect(formatPaise(-5n)).toBe("-0.05");
    expect(formatDelta(100n)).toBe("+1.00");
    expect(formatDelta(-100n)).toBe("-1.00");
  });

  it("formats virtual time", () => {
    expect(formatTimeNs(500)).toBe("500 ns");
    expect(formatTimeNs(1_500_000)).toBe("1.500 ms");
    expect(formatTimeNs(2_003_450_000)).toBe("2.003 s");
  });
});
