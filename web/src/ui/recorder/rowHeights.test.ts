import { describe, expect, it } from "vitest";
import { RowHeights } from "./rowHeights.ts";

/** The same answers by summing heights one by one. */
function naiveTop(hs: readonly number[], i: number): number {
  return hs.slice(0, i - 1).reduce((a, b) => a + b, 0);
}

describe("RowHeights", () => {
  it("places rows of the estimated height until they are measured", () => {
    const r = new RowHeights(10, 28);
    expect(r.top(1)).toBe(0);
    expect(r.top(4)).toBe(84);
    expect(r.total()).toBe(280);
    expect(r.rowAt(0)).toBe(1);
    expect(r.rowAt(27.9)).toBe(1);
    expect(r.rowAt(28)).toBe(2);
    expect(r.rowAt(10_000)).toBe(10);
  });

  it("moves every row below a measured one, and finds rows by offset (wrapped event text, design review 10, J8)", () => {
    const n = 37;
    const r = new RowHeights(n, 28);
    const hs = Array.from({ length: n }, () => 28);
    for (const [i, px] of [[3, 44], [10, 60], [11, 28], [37, 76], [1, 44], [20, 30]] as const) {
      expect(r.set(i, px)).toBe(px !== 28);
      hs[i - 1] = px;
    }
    expect(r.set(3, 44)).toBe(false);
    for (let i = 1; i <= n + 1; i++) expect(r.top(i), `top of ${i}`).toBe(naiveTop(hs, i));
    for (let i = 1; i <= n; i++) {
      const top = naiveTop(hs, i);
      expect(r.rowAt(top), `row at ${top}`).toBe(i);
      expect(r.rowAt(top + (hs[i - 1] ?? 0) - 0.5)).toBe(i);
    }
    expect(r.height(10)).toBe(60);
  });

  it("handles an empty list", () => {
    const r = new RowHeights(0, 28);
    expect(r.total()).toBe(0);
    expect(r.rowAt(50)).toBe(1);
  });
});
