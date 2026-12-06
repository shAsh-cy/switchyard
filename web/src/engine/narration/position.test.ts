import { describe, expect, it } from "vitest";
import { afterText, eventName, eventText, flowWindow, narratedAt, numbering, positionText, stepAt } from "./position.ts";

describe("positionText", () => {
  it("reads the story step and the event at the playhead (design review 10, J4)", () => {
    expect(positionText(78, 273, { index: 59, count: 74 })).toBe("step 60 of 74, event 78");
  });

  it("says the playhead is before the first step", () => {
    expect(positionText(3, 49, { index: -1, count: 30 })).toBe("before step 1 of 30, event 3");
  });

  it("counts the run's events without a payment or without steps", () => {
    expect(positionText(8, 273, null)).toBe("event 8 of 273");
    expect(positionText(8, 273, { index: -1, count: 0 })).toBe("event 8 of 273");
  });
});

describe("one numbering for the readout, the inspector, and the freeze card (design review 10, J4)", () => {
  const step = { index: 59, count: 74 };

  it("names the same step and event in each", () => {
    expect(numbering(78, step)).toEqual({ step: 60, steps: 74, event: "event 78" });
    expect(afterText(78, step)).toBe("after step 60, event 78");
    expect(eventName(78)).toBe("event 78");
    for (const text of [positionText(78, 273, step), afterText(78, step)]) {
      expect(text).toContain("step 60");
      expect(text.endsWith(eventName(78))).toBe(true);
    }
  });

  it("names only the event without story steps, and says when no step has happened yet", () => {
    expect(afterText(78, null)).toBe("after event 78");
    expect(afterText(3, { index: -1, count: 5 })).toBe("after event 3, before step 1");
  });

  it("finds the step in effect at any event, as the readout does at the playhead", () => {
    expect(stepAt([7, 9, 15], 6)).toEqual({ index: -1, count: 3 });
    expect(stepAt([7, 9, 15], 7)).toEqual({ index: 0, count: 3 });
    expect(stepAt([7, 9, 15], 14)).toEqual({ index: 1, count: 3 });
    expect(stepAt([7, 9, 15], 99)).toEqual({ index: 2, count: 3 });
  });
});

describe("eventText", () => {
  it("names the event at the playhead, for the readout's tooltip", () => {
    expect(eventText(8, 49)).toBe("event 8 of 49");
  });
});

describe("narratedAt", () => {
  it("finds the last story step at or before the playhead", () => {
    expect(narratedAt([7, 9, 15], 6)).toBeNull();
    expect(narratedAt([7, 9, 15], 7)).toBe(7);
    expect(narratedAt([7, 9, 15], 14)).toBe(9);
    expect(narratedAt([7, 9, 15], 99)).toBe(15);
  });
});

describe("flowWindow", () => {
  it("shows the steps around the current one, clamped to the story", () => {
    expect(flowWindow(-1, 30)).toEqual([0, 8]);
    expect(flowWindow(10, 30)).toEqual([8, 16]);
    expect(flowWindow(29, 30)).toEqual([22, 30]);
    expect(flowWindow(2, 5)).toEqual([0, 5]);
  });
});
