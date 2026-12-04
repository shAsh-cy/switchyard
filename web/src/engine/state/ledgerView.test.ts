import { describe, expect, it } from "vitest";
import { EventKind, MutationCount } from "../../gen/constants.ts";
import { SYNTHETIC_PARAMS, cleanStory, m05Story } from "../fixtures/stories.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import { eventFields } from "../model/eventFields.ts";
import { caughtBy, measured, mutationTable } from "../model/mutationTable.ts";
import { density } from "../timeline/minimap.ts";
import { CheckpointIndex } from "./checkpoints.ts";
import { conservation, ledgerRows, paymentLedger } from "./ledgerView.ts";
import { TraceIndex } from "./traceIndex.ts";

const story = (id: keyof typeof SYNTHETIC_PARAMS) => SYNTHETIC_PARAMS[id];

describe("ledger view", () => {
  const d = new BinaryTraceDecoder(cleanStory(story("clean")));
  const idx = new CheckpointIndex(d, 16);

  it("shows the delta of the posting at the playhead", () => {
    let posting = 0;
    for (let s = 10; s <= d.length && posting === 0; s++) if (d.kind(s) === EventKind.EvPosting) posting = s;
    const rows = ledgerRows(idx.stateAt(posting), d, posting, 1n);
    const changed = rows.filter((r) => r.delta !== 0n);
    expect(changed.map((r) => [r.label, r.delta])).toEqual([
      ["bank1/holds", 50_000n],
      ["bank1/16", -50_000n],
    ]);
    expect(rows.some((r) => r.label.endsWith("funding"))).toBe(false);
  });

  it("lists the payment's accounts first with what the payment moved so far", () => {
    const index = new TraceIndex(d);
    const events = index.eventsOf(1n);
    let reserve = 0;
    for (const s of events) if (reserve === 0 && d.kind(s) === EventKind.EvPosting) reserve = s;
    const atReserve = paymentLedger(idx.stateAt(reserve), d, events, reserve, 1n);
    expect(atReserve?.map((r) => [r.role, r.label, r.change, r.touched])).toEqual([
      ["payer", "bank1/16", -50_000n, true],
      ["holds", "bank1/holds", 50_000n, true],
      ["payable", "bank1/payable", 0n, false],
      ["receivable", "bank2/receivable", 0n, false],
      ["payee", "bank2/17", 0n, false],
    ]);
    // After the commit and the credit, holds are back to where they started and the payee is up.
    const end = paymentLedger(idx.stateAt(d.length), d, events, d.length, 1n);
    expect(end?.map((r) => [r.role, r.change])).toEqual([
      ["payer", -50_000n],
      ["holds", 0n],
      ["payable", 50_000n],
      ["receivable", -50_000n],
      ["payee", 50_000n],
    ]);
    expect(end?.every((r) => !r.touched)).toBe(true);
    expect(paymentLedger(idx.stateAt(1), d, events, 1, 1n)).toBeNull();
  });

  it("reports in flight mid-payment and balanced at the end", () => {
    let credit = 0;
    for (let s = 1; s <= d.length; s++) if (d.kind(s) === EventKind.EvPosting && d.msg(s) === 30) credit = s;
    expect(conservation(idx.stateAt(credit)).status).toBe("in-flight");
    expect(conservation(idx.stateAt(d.length)).status).toBe("balanced");
  });

  it("reports money not conserved after the M05 violation", () => {
    const m = new BinaryTraceDecoder(m05Story(story("m05")));
    const c = conservation(new CheckpointIndex(m, 16).stateAt(m.length));
    expect(c.status).toBe("unbalanced");
    expect(c.openPayments).toBe(0);
  });

  it("names the fields of a posting", () => {
    const fields = new Map(eventFields(d, 2));
    expect(fields.get("kind")).toBe("Posting");
    expect(fields.get("to account")).toBe("bank1/16 (0x300000000000010)");
  });

  it("bins events for the minimap", () => {
    const dens = density(d, 10, 1n);
    expect(dens.all.reduce((a, b) => a + b, 0)).toBe(d.length);
    expect(dens.txn.reduce((a, b) => a + b, 0)).toBeGreaterThan(10);
  });
});

describe("mutation table", () => {
  it("shows no numbers while the table is unmeasured", () => {
    expect(mutationTable.mutations).toHaveLength(MutationCount);
    const row = mutationTable.mutations[0];
    if (row === undefined) throw new Error("empty table");
    expect(measured({ ...mutationTable, measured: false }, row)).toBeNull();
    expect(measured({ ...mutationTable, measured: true }, { ...row, detected: 3, searches: 5, median_seeds: 120, median_ms: null })).toEqual({
      detected: "3 of 5",
      medianSeeds: "120",
      medianMs: "none detected",
    });
  });

  it("lists the invariants that fired, in invariant order, against the expected ones", () => {
    const row = mutationTable.mutations[0];
    if (row === undefined) throw new Error("empty table");
    const t = { ...mutationTable, measured: true };
    expect(caughtBy({ ...t, measured: false }, row)).toBeNull();
    expect(caughtBy(t, { ...row, expected: ["I2"], searches: 20, fired: { I8: 19 } })).toEqual({
      text: "I8 in 19 of 20 searches",
      unexpected: true,
    });
    expect(caughtBy(t, { ...row, expected: ["I8", "I9"], searches: 20, fired: { I10: 1, I8: 2, I3: 15 } })).toEqual({
      text: "I3 in 15, I8 in 2, I10 in 1 of 20 searches",
      unexpected: true,
    });
    expect(caughtBy(t, { ...row, expected: ["I2"], searches: 20, fired: { I2: 20 } })).toEqual({
      text: "I2 in 20 of 20 searches",
      unexpected: false,
    });
    expect(caughtBy(t, { ...row, fired: {} })).toEqual({ text: "none", unexpected: false });
  });
});
