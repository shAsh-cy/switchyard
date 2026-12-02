import { describe, expect, it } from "vitest";
import { EventKind } from "../../gen/constants.ts";
import { STORIES } from "../../fixtures/catalog.ts";
import { cleanStory, m05Story } from "../fixtures/stories.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import { eventFields } from "../model/eventFields.ts";
import { measured, mutationTable } from "../model/mutationTable.ts";
import { density } from "../timeline/minimap.ts";
import { CheckpointIndex } from "./checkpoints.ts";
import { conservation, ledgerRows } from "./ledgerView.ts";

const story = (id: string) => {
  const s = STORIES.find((x) => x.id === id);
  if (s === undefined) throw new Error(id);
  return s;
};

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
    expect(mutationTable.mutations).toHaveLength(10);
    const row = mutationTable.mutations[0];
    if (row === undefined) throw new Error("empty table");
    expect(measured({ ...mutationTable, measured: false }, row)).toBeNull();
    expect(measured({ ...mutationTable, measured: true }, { ...row, detected: 3, searches: 5, median_seeds: 120, median_ms: null })).toEqual({
      detected: "3 of 5",
      medianSeeds: "120",
      medianMs: "none detected",
    });
  });
});
