import { describe, expect, it } from "vitest";
import { positionText } from "./position.ts";

describe("positionText", () => {
  it("names the story step and the event at the playhead in one readout", () => {
    expect(positionText(8, 49, { index: 1, count: 30 })).toBe("step 2 of 30, event 8");
  });

  it("says the playhead is before the first step", () => {
    expect(positionText(0, 49, { index: -1, count: 30 })).toBe("before step 1 of 30, event 0");
  });

  it("counts the run's events without a payment or without steps", () => {
    expect(positionText(8, 273, null)).toBe("event 8 of 273");
    expect(positionText(8, 273, { index: -1, count: 0 })).toBe("event 8 of 273");
  });
});
