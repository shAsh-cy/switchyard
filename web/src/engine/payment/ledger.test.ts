import { describe, expect, it } from "vitest";
import { EventKind } from "../../gen/constants.ts";
import { SYNTHETIC_PARAMS, cleanStory } from "../fixtures/stories.ts";
import { CheckpointIndex } from "../state/checkpoints.ts";
import { TraceIndex } from "../state/traceIndex.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import { paymentFacts } from "./facts.ts";
import { paymentLedger } from "./ledger.ts";

describe("paymentLedger", () => {
  const d = new BinaryTraceDecoder(cleanStory(SYNTHETIC_PARAMS.clean));
  const idx = new CheckpointIndex(d, 16);

  it("lists the payment's accounts first with what the payment moved so far", () => {
    const index = new TraceIndex(d);
    const events = index.eventsOf(1n);
    const f = paymentFacts(d, events, 1n);
    if (f === null) throw new Error("no Pay");
    let reserve = 0;
    for (const s of events) if (reserve === 0 && d.kind(s) === EventKind.EvPosting) reserve = s;
    const atReserve = paymentLedger(idx.stateAt(reserve), d, events, reserve, f);
    expect(atReserve?.map((r) => [r.role, r.label, r.change, r.touched])).toEqual([
      ["payer", "bank1/16", -50_000n, true],
      ["holds", "bank1/holds", 50_000n, true],
      ["payable", "bank1/payable", 0n, false],
      ["receivable", "bank2/receivable", 0n, false],
      ["payee", "bank2/17", 0n, false],
    ]);
    // After the commit and the credit, holds are back to where they started and the payee is up.
    const end = paymentLedger(idx.stateAt(d.length), d, events, d.length, f);
    expect(end?.map((r) => [r.role, r.change])).toEqual([
      ["payer", -50_000n],
      ["holds", 0n],
      ["payable", 50_000n],
      ["receivable", -50_000n],
      ["payee", 50_000n],
    ]);
    expect(end?.every((r) => !r.touched)).toBe(true);
    expect(paymentLedger(idx.stateAt(1), d, events, 1, f)).toBeNull();
  });

});
