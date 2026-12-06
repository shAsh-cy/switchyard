import { describe, expect, it } from "vitest";
import { SYNTHETIC_PARAMS, m05Story } from "../fixtures/stories.ts";
import { CheckpointIndex } from "../state/checkpoints.ts";
import { TraceIndex } from "../state/traceIndex.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import { describeEvent, withoutNode } from "./describe.ts";
import { TraceWriter, emptyRecord } from "../trace/writer.ts";
import { EventKind, MsgKind, NodeID, Result, TimerKind } from "../../gen/constants.ts";
import { explainViolation } from "./explain.ts";
import { formatDelta, formatPaise, formatTimeNs } from "./units.ts";

describe("explainViolation", () => {
  it("explains the M05 late credit in plain language", () => {
    const d = new BinaryTraceDecoder(m05Story(SYNTHETIC_PARAMS.m05));
    const index = new TraceIndex(d);
    const seq = index.violations[0] ?? 0;
    const state = new CheckpointIndex(d, 32).stateAt(seq);
    const v = state.violations[0];
    if (v === undefined) throw new Error("no violation");
    const e = explainViolation(v, state, index);
    expect(e.headline).toBe("Credit applied after the debit was voided: 500.00 INR created (I3)");
    expect(e.detail).toMatch(/without recording a CREDIT_CANCELLED tombstone/);
    // The steps cite and word each event; the detail adds only what they do not say (design review 10, J8).
    expect(e.detail).not.toMatch(/event \d|voided the reserved debit/);
    expect(e.detail).toMatch(/money the payer still holds/);
    expect(e.rule).toMatch(/ever both credited and voided/);
    expect(describeEvent(d, seq)).toBe("violation of I3 atomicity at bank2, txn 1");
  });
});

describe("describeEvent", () => {
  it("names a stale deadline that a node ignores, and an ignored message with its result", () => {
    const w = new TraceWriter({ seed: 1n, mutationBits: 0n, profileDigest: 0n, nodeCount: 4, bankCount: 2 });
    const sw = NodeID.NodeSwitch;
    w.push({ ...emptyRecord, kind: EventKind.EvIgnored, node: sw, peer: sw, txn: 1n, msg: MsgKind.MsgNone, result: TimerKind.TimerCreditDeadline });
    w.push({ ...emptyRecord, kind: EventKind.EvIgnored, node: sw, peer: NodeID.FirstBank, txn: 1n, msg: MsgKind.MsgReserveReply, result: Result.ResultReserved });
    const d = new BinaryTraceDecoder(w.finish());
    expect(describeEvent(d, 1)).toBe("switch ignores a stale timer: credit deadline for txn 1, the payment has moved on");
    expect(describeEvent(d, 1)).not.toMatch(/msg 0|DECLINED/);
    expect(describeEvent(d, 2)).toBe("switch ignores ReserveReply RESERVED from bank1");
  });

  it("drops the leading node name for a table whose node column shows it", () => {
    expect(withoutNode("bank2 posts credit 1.00 INR from bank2/receivable to bank2/16", "bank2")).toBe("posts credit 1.00 INR from bank2/receivable to bank2/16");
    expect(withoutNode("network drops Credit from switch to bank2", "bank2")).toBe("network drops Credit from switch to bank2");
    expect(withoutNode("bank12 restarts", "bank1")).toBe("bank12 restarts");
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
