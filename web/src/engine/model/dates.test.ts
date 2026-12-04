import { describe, expect, it } from "vitest";
import { formatSeconds, formatUntil, formatUtc, formatUtcDay } from "./dates.ts";

describe("dates", () => {
  it("formats an instant in ISO order in UTC", () => {
    expect(formatUtc("2026-12-05T21:46:26Z")).toBe("2026-12-05 21:46 UTC");
    expect(formatUtc("2026-01-02T03:04:05+05:30")).toBe("2026-01-01 21:34 UTC");
    expect(formatUtcDay("2026-12-04T21:17:17Z")).toBe("2026-12-04");
    expect(formatUtc("not a date")).toBe("not a date");
  });

  it("formats seconds in minutes and seconds", () => {
    expect(formatSeconds(0)).toBe("0 s");
    expect(formatSeconds(45)).toBe("45 s");
    expect(formatSeconds(60)).toBe("1 min");
    expect(formatSeconds(306)).toBe("5 min 6 s");
    expect(formatSeconds(3600)).toBe("1 h");
    expect(formatSeconds(3900)).toBe("1 h 5 min");
    expect(formatSeconds(-3)).toBe("0 s");
  });

  it("says how long until a time", () => {
    const now = Date.parse("2026-12-04T21:46:26Z");
    expect(formatUntil("2026-12-05T21:46:26Z", now)).toBe("in 24 h");
    expect(formatUntil("2026-12-04T21:51:32Z", now)).toBe("in 5 min 6 s");
    expect(formatUntil("2026-12-04T21:46:00Z", now)).toBe("expired");
    expect(formatUntil("nope", now)).toBe("");
  });
});
