import { describe, expect, it } from "vitest";
import { flowWindow, positionText } from "./position.ts";

describe("positionText", () => {
  it("names the event and the story step at the playhead in one readout, one word for each (design review 8, finding 10)", () => {
    expect(positionText(8, 49, { index: 1, count: 30 })).toBe("event 8 of 49, story step 2 of 30");
  });

  it("says the playhead is before the first step", () => {
    expect(positionText(0, 49, { index: -1, count: 30 })).toBe("event 0 of 49, before story step 1 of 30");
  });

  it("counts the run's events without a payment or without steps", () => {
    expect(positionText(8, 273, null)).toBe("event 8 of 273");
    expect(positionText(8, 273, { index: -1, count: 0 })).toBe("event 8 of 273");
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
