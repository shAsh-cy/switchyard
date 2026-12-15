import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EventKind, InvariantID } from "../../gen/constants.ts";
import { SYNTHETIC_PARAMS, cleanStory, m05Story } from "../fixtures/stories.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import { CheckpointIndex } from "./checkpoints.ts";
import { CHECKED_WHEN, inspect } from "./inspection.ts";
import { conservation, ledgerRows } from "./ledgerView.ts";

const clean = new BinaryTraceDecoder(cleanStory(SYNTHETIC_PARAMS.clean));
const cleanStates = new CheckpointIndex(clean, 16);
const m05 = new BinaryTraceDecoder(m05Story(SYNTHETIC_PARAMS.m05));
const m05States = new CheckpointIndex(m05, 16);
const standing = (i: ReturnType<typeof inspect>, id: number) => i.invariants.find((r) => r.id === id)?.standing;

describe("inspect", () => {
  it("reads the ledger, the rows, and the conservation status of the event", () => {
    let posting = 0;
    for (let s = 10; s <= clean.length && posting === 0; s++) if (clean.kind(s) === EventKind.EvPosting) posting = s;
    const state = cleanStates.stateAt(posting);
    const i = inspect(state, clean, 1n);
    expect(i.seq).toBe(posting);
    expect(i.conservation).toEqual(conservation(state));
    expect(i.rows).toEqual(ledgerRows(state, clean, posting));
    expect(i.broken).toBeNull();
    expect(i.imbalance).toBeNull();
  });

  it("scales the weighbridge by the payment's amount, or the largest seen without one", () => {
    const state = cleanStates.stateAt(clean.length);
    const amount = state.txns.get(1n)?.amount;
    expect(amount).toBeGreaterThan(0n);
    expect(inspect(state, clean, 1n).weighbridge).toEqual({ drift: 0n, unbalanced: false, inFlight: false, reference: amount });
    expect(inspect(state, clean, null).weighbridge.reference).toBe(amount);
    expect(inspect(cleanStates.stateAt(1), clean, null).weighbridge.reference).toBe(0n);
  });

  it("says the quiescence invariants wait for the end, and hold once a clean run ends", () => {
    const mid = inspect(cleanStates.stateAt(20), clean, null);
    expect(standing(mid, InvariantID.InvI3)).toBe("holds");
    expect(standing(mid, InvariantID.InvI7)).toBe("at quiescence");
    const end = inspect(cleanStates.stateAt(clean.length), clean, null);
    for (const r of end.invariants) expect(r.standing, r.name).toBe("holds");
  });

  it("names the violation, the money destroyed or created, and the checks never reached", () => {
    const i = inspect(m05States.stateAt(m05.length), m05, 1n);
    expect(i.broken).not.toBeNull();
    const v = i.invariants.find((r) => r.standing === "violated");
    expect(v?.seq).toBe(i.broken?.seq);
    expect(v?.name).toMatch(/^I\d+ /);
    expect(standing(i, InvariantID.InvI7)).toBe("not reached");
    expect(i.weighbridge.unbalanced).toBe(true);
    expect(i.imbalance).toMatch(/^[+-][\d,]+\.\d{2}\u00a0INR (created|destroyed), money not conserved$/);
    expect(i.imbalance).toContain(i.weighbridge.drift > 0n ? "created" : "destroyed");
  });
});

describe("when the invariants are checked", () => {
  // docs/INVARIANTS.md is the normative text; the tab says what it says.
  const doc = readFileSync(new URL("../../../../docs/INVARIANTS.md", import.meta.url), "utf8").replace(/\s+/g, " ");

  it("follows docs/INVARIANTS.md: I1 to I6 and I11 after every event, I7 to I9 at quiescence, I10 in the client", () => {
    expect(doc).toContain("I1 to I6 are checked after every event");
    expect(doc).toContain("I11 is also checked after every event");
    expect(doc).toContain("I7 to I9 are checked at quiescence: after the heal phase");
    expect(doc).toMatch(/I10 needs to know what the client asked for .* so the simulated client in `internal\/sim` checks it/);
    expect(CHECKED_WHEN).toBe(
      "I1 to I6 and I11 are checked after every event. I7 to I9 are checked at quiescence, after the heal phase. I10 is checked by the simulated client.",
    );
  });
});
