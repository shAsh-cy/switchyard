import { describe, expect, it } from "vitest";
import mutations from "../../gen/mutations.json";
import soak from "../../gen/soak.json";
import { compactCount, readEvidence } from "./evidence.ts";

const table = { measured: true, command: "switchyard-sim mutation-table", mutations: [{ id: "M01", detected: 0 }, { id: "M02", detected: 20 }, { id: "M03", detected: 3 }] };

describe("readEvidence", () => {
  it("reads the committed reports without typing a number by hand", () => {
    const e = readEvidence(soak, mutations);
    expect(e.mutationsTotal).toBe(mutations.mutations.length);
    expect(e.mutationsCaught).toBe(mutations.mutations.filter((m) => m.detected > 0).length);
    if (!soak.measured) {
      expect(e.seedsClean).toEqual({ measured: false });
      expect(e.events).toEqual({ measured: false });
    }
  });

  it("says not measured until the soak has run", () => {
    const e = readEvidence({ measured: false, command: null, result: null }, table);
    expect(e.seedsClean.measured).toBe(false);
    expect(e.events.measured).toBe(false);
    expect(e.soakCommand).toBeNull();
    expect(e.mutationsCaught).toBe(2);
    expect(e.mutationsTotal).toBe(3);
    expect(e.mutations).toEqual([
      { id: "M01", caught: false },
      { id: "M02", caught: true },
      { id: "M03", caught: true },
    ]);
  });

  it("reads seeds and events from a measured clean soak", () => {
    const e = readEvidence({ measured: true, command: "switchyard-sim search", result: { seeds: 1_200_000, events: 9_876_543_210, violation: null } }, table);
    expect(e.seedsClean).toEqual({ measured: true, value: 1_200_000 });
    expect(e.events).toEqual({ measured: true, value: 9_876_543_210 });
    expect(e.soakViolation).toBe(false);
  });

  it("never reports clean seeds when the soak found a violation", () => {
    const e = readEvidence({ measured: true, command: "c", result: { seeds: 10, events: 100, violation: { seed: 3 } } }, table);
    expect(e.soakViolation).toBe(true);
    expect(e.seedsClean.measured).toBe(false);
    expect(e.events).toEqual({ measured: true, value: 100 });
  });

  it("counts nothing caught from an unmeasured mutation table", () => {
    const e = readEvidence({ measured: false, command: null, result: null }, { ...table, measured: false });
    expect(e.mutationsCaught).toBe(0);
    expect(e.mutations.every((m) => !m.caught)).toBe(true);
  });
});

describe("compactCount", () => {
  it("rounds large counts to a word", () => {
    expect(compactCount(950)).toEqual({ value: "950", unit: "" });
    expect(compactCount(9_999)).toEqual({ value: "9,999", unit: "" });
    expect(compactCount(12_300)).toEqual({ value: "12.3", unit: "thousand" });
    expect(compactCount(4_500_000)).toEqual({ value: "4.5", unit: "million" });
    expect(compactCount(250_000_000)).toEqual({ value: "250", unit: "million" });
    expect(compactCount(6_700_000_000)).toEqual({ value: "6.7", unit: "billion" });
  });
});
