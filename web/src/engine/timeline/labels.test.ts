import { describe, expect, it } from "vitest";
import { LabelPlacer, layoutBadges, overlaps, segmentHitsBox } from "./labels.ts";

describe("segmentHitsBox", () => {
  const box = { x: 10, y: 10, w: 20, h: 10 };

  it("finds a line through the box, a line ending inside it, and one along an edge", () => {
    expect(segmentHitsBox({ x0: 0, y0: 0, x1: 40, y1: 30 }, box)).toBe(true);
    expect(segmentHitsBox({ x0: 0, y0: 15, x1: 15, y1: 15 }, box)).toBe(true);
    expect(segmentHitsBox({ x0: 20, y0: 0, x1: 20, y1: 40 }, box)).toBe(true);
  });

  it("ignores a line that passes beside or stops short of the box", () => {
    expect(segmentHitsBox({ x0: 0, y0: 0, x1: 40, y1: 5 }, box)).toBe(false);
    expect(segmentHitsBox({ x0: 0, y0: 15, x1: 8, y1: 15 }, box)).toBe(false);
    expect(segmentHitsBox({ x0: 0, y0: 30, x1: 40, y1: 25 }, box)).toBe(false);
  });
});

describe("LabelPlacer.placePreferring", () => {
  const bounds = { x: 0, y: 0, w: 100, h: 100 };

  it("takes the first candidate that is not avoided", () => {
    const p = new LabelPlacer(bounds);
    const a = { x: 0, y: 0, w: 10, h: 10 };
    const b = { x: 20, y: 0, w: 10, h: 10 };
    expect(p.placePreferring([a, b], (c) => c === a)).toBe(b);
  });

  it("falls back to the first candidate that fits when every one is avoided", () => {
    const p = new LabelPlacer(bounds);
    p.block({ x: 0, y: 0, w: 10, h: 10 });
    const a = { x: 0, y: 0, w: 10, h: 10 };
    const b = { x: 20, y: 0, w: 10, h: 10 };
    const c = { x: 40, y: 0, w: 10, h: 10 };
    expect(p.placePreferring([a, b, c], () => true)).toBe(b);
    expect(p.count).toBe(2);
  });
});

describe("layoutBadges", () => {
  const r = 8;
  const box = (b: { x: number; y: number }) => ({ x: b.x - r, y: b.y - r, w: 2 * r, h: 2 * r });

  it("keeps a badge on its event when nothing is in the way", () => {
    expect(layoutBadges([{ x: 100, y: 50, n: 1 }], r, [], 0, 500)).toEqual([{ x: 100, y: 50, n: 1 }]);
  });

  it("sets badges of events at one instant side by side, clear of the violation diamond", () => {
    const diamond = { x: 291, y: 41, w: 18, h: 18 };
    const out = layoutBadges(
      [
        { x: 300, y: 50, n: 5 },
        { x: 300, y: 50, n: 6 },
        { x: 300, y: 50, n: 7 },
      ],
      r,
      [diamond],
      0,
      500,
    );
    expect(out.map((b) => b.n)).toEqual([5, 6, 7]);
    // They read in order, left to right.
    expect(out.map((b) => b.x)).toEqual(out.map((b) => b.x).sort((a, b) => a - b));
    for (let i = 0; i < out.length; i++) {
      const a = out[i];
      if (a === undefined) continue;
      expect(a.y).toBe(50);
      expect(overlaps(box(a), diamond)).toBe(false);
      for (const b of out.slice(i + 1)) expect(overlaps(box(a), box(b))).toBe(false);
    }
  });

  it("stays inside the plot at its right edge", () => {
    const out = layoutBadges(
      [
        { x: 490, y: 50, n: 1 },
        { x: 490, y: 50, n: 2 },
      ],
      r,
      [],
      0,
      500,
    );
    for (const b of out) expect(b.x + r).toBeLessThanOrEqual(500);
    expect(out[0]?.x).not.toBe(out[1]?.x);
  });
});
