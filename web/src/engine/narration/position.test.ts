import { describe, expect, it } from "vitest";
import { eventText, flowWindow, narratedAt, positionText } from "./position.ts";

describe("positionText", () => {
  it("reads the story step at the playhead, one position in the recorder (design review 9, H7)", () => {
    expect(positionText(8, 49, { index: 1, count: 30 })).toBe("step 2 of 30");
  });

  it("says the playhead is before the first step", () => {
    expect(positionText(0, 49, { index: -1, count: 30 })).toBe("before step 1 of 30");
  });

  it("counts the run's events without a payment or without steps", () => {
    expect(positionText(8, 273, null)).toBe("event 8 of 273");
    expect(positionText(8, 273, { index: -1, count: 0 })).toBe("event 8 of 273");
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
