// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { laneColor, readPalette, readTokens } from "./theme.ts";

describe("theme tokens", () => {
  it("reads the tokens named, from the element's computed style", () => {
    const el = document.createElement("div");
    el.style.setProperty("--yard-clear", " #43d17e ");
    el.style.setProperty("--lane-switch", "#c792ea");
    document.body.append(el);
    try {
      expect(readTokens({ ok: "--yard-clear", none: "--not-a-token" }, el)).toEqual({ ok: "#43d17e", none: "" });
      const p = readPalette(el);
      expect(p.aspects.clear).toBe("#43d17e");
      expect(p.lanes).toHaveLength(5);
      expect(p.lanes[1]).toBe("#c792ea");
    } finally {
      el.remove();
    }
  });

  it("gives each lane its accent, and every bank after bank2 the extra one", () => {
    expect(["psp", "switch", "bank1", "bank2", "bank3", "bank7"].map(laneColor)).toEqual([
      "var(--lane-psp)",
      "var(--lane-switch)",
      "var(--lane-bank1)",
      "var(--lane-bank2)",
      "var(--lane-bank-extra)",
      "var(--lane-bank-extra)",
    ]);
  });
});
