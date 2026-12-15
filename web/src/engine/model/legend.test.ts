import { describe, expect, it } from "vitest";
import { EventKind } from "../../gen/constants.ts";
import { COMPACT_ENTRIES, compactEntries, faintMeaning, legendEntries, legendKeys, type LegendCar, type LegendSource, type LegendView } from "./legend.ts";

// Seqs 1 to 4: a Pay sent and delivered, a ReserveReply sent and lost, a state change, a timer.
const kinds = [EventKind.EvSend, EventKind.EvSend, EventKind.EvTransition, EventKind.EvTimer];
const source: LegendSource = { decoder: { kind: (s) => kinds[s - 1] ?? 0 } };
const car: LegendCar = { kind: "request", lost: false, duplicate: false, delayed: false, reordered: false };
const base: LegendView = {
  events: [1, 2, 3, 4],
  cars: [car, { ...car, kind: "reply", lost: true }],
  bands: false,
  tones: new Set(["info"]),
  frozen: false,
  chain: false,
  allTraffic: false,
  breaks: false,
  crowded: false,
};

describe("legendKeys", () => {
  it("lists only the glyphs the payment's events and messages draw", () => {
    expect([...legendKeys(source, base)].sort()).toEqual(["faint", "in flight", "lost", "overview", "reply", "request", "state chip", "timer"]);
  });

  it("adds what the view state draws: a freeze-frame, all traffic, breaks, bands", () => {
    const keys = legendKeys(source, { ...base, frozen: true, allTraffic: true, breaks: true, bands: true, crowded: true, tones: new Set(["fault", "outcome"]) });
    for (const k of ["freeze-frame step", "causal chain", "violation", "duplicated", "delayed", "axis break", "node down, partition", "crash", "restart", "N labels hidden", "story step: fault or retry", "story step: outcome"]) {
      expect(keys.has(k as never), k).toBe(true);
    }
  });

  it("names a reordered message delayed, and a lost one lost alone", () => {
    const keys = legendKeys(source, { ...base, cars: [{ ...car, reordered: true }, { ...car, lost: true, duplicate: true }] });
    expect(keys.has("delayed")).toBe(true);
    expect(keys.has("lost")).toBe(true);
    expect(keys.has("duplicated")).toBe(false);
  });

  it("keeps every entry without a payment", () => {
    expect(legendKeys(source, { ...base, events: null, cars: null }).size).toBe(21);
  });
});

describe("legendEntries", () => {
  it("lists the present entries in one order, and the one-line key is a prefix of it", () => {
    const views: LegendView[] = [base, { ...base, frozen: true, crowded: true }, { ...base, allTraffic: true, breaks: true, bands: true }];
    for (const v of views) {
      const present = legendKeys(source, v);
      const full = legendEntries(present);
      const compact = compactEntries(present);
      expect(new Set(full)).toEqual(present);
      expect(compact.length).toBe(Math.min(COMPACT_ENTRIES, full.length));
      expect(full.slice(0, compact.length)).toEqual(compact);
    }
    expect(compactEntries(legendKeys(source, base))).not.toContain("freeze-frame step");
    expect(compactEntries(undefined)).toEqual(legendEntries(undefined).slice(0, COMPACT_ENTRIES));
  });
});

describe("faintMeaning", () => {
  it("names only the faint arrows the view draws", () => {
    expect(faintMeaning({ frozen: false, allTraffic: false })).toBe("not reached yet");
    expect(faintMeaning({ frozen: false, allTraffic: true })).toBe("not reached yet or another payment");
    // A freeze-frame leaves its payment's messages off the chain out: no faint arrow is one of those.
    expect(faintMeaning({ frozen: true, allTraffic: false })).toBe("not reached yet");
    expect(faintMeaning({ frozen: true, allTraffic: true })).toBe("not reached yet or another payment");
  });
});
