import { describe, expect, it } from "vitest";
import { overlaps, type Box } from "../geometry.ts";
import { LabelPlacer, layoutBadges, moveOffLines, segmentHitsBox, withoutOverlaps } from "./labels.ts";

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

describe("withoutOverlaps", () => {
  const at = (name: string, x: number, y: number, w = 20, h = 10) => ({ name, box: { x, y, w, h } });

  it("keeps texts that do not overlap, edges touching included, in their order", () => {
    const texts = [at("a", 0, 0), at("b", 20, 0), at("c", 0, 10)];
    expect(withoutOverlaps(texts)).toEqual({ kept: texts, dropped: [] });
  });

  it("leaves out the later of two texts that overlap, so priority decides", () => {
    const first = at("first", 0, 0);
    const second = at("second", 10, 5);
    const third = at("third", 15, 8);
    const { kept, dropped } = withoutOverlaps([first, second, third]);
    expect(kept.map((t) => t.name)).toEqual(["first"]);
    expect(dropped.map((t) => t.name)).toEqual(["second", "third"]);
  });

  it("compares with the texts kept only: one left out does not push out another", () => {
    const { kept } = withoutOverlaps([at("a", 0, 0), at("b", 15, 0), at("c", 30, 0)]);
    expect(kept.map((t) => t.name)).toEqual(["a", "c"]);
  });

  it("leaves out a text over a box drawn elsewhere", () => {
    const { kept, dropped } = withoutOverlaps([at("a", 0, 0), at("b", 40, 0)], [{ x: 45, y: 2, w: 4, h: 4 }]);
    expect(kept.map((t) => t.name)).toEqual(["a"]);
    expect(dropped.map((t) => t.name)).toEqual(["b"]);
  });

  it("leaves no two kept texts overlapping, for any boxes", () => {
    let seed = 7;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    for (let round = 0; round < 50; round++) {
      const texts = Array.from({ length: 40 }, (_, i) => at(String(i), rand() * 200, rand() * 100, 5 + rand() * 40, 8 + rand() * 8));
      const { kept, dropped } = withoutOverlaps(texts);
      expect(kept.length + dropped.length).toBe(texts.length);
      kept.forEach((a, i) => {
        for (const b of kept.slice(i + 1)) expect(overlaps(a.box, b.box)).toBe(false);
      });
      for (const d of dropped) expect(kept.some((k) => overlaps(k.box, d.box))).toBe(true);
    }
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

  it("sets badges of events at one instant side by side on a callout row, clear of the violation diamond", () => {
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
      // One row above the lane, each tied to its event by a leader.
      expect(a.y).toBe(out[0]?.y);
      expect(a.y + r).toBeLessThanOrEqual(diamond.y);
      expect({ ax: a.ax, ay: a.ay }).toEqual({ ax: 300, ay: 50 });
      expect(overlaps(box(a), diamond)).toBe(false);
      for (const b of out.slice(i + 1)) expect(overlaps(box(a), box(b))).toBe(false);
    }
  });

  it("keeps numeric order left to right when crowded steps on one lane are numbered out of order in time", () => {
    // Steps 3 and 5 share an instant with step 4 a pixel later, and 9 sits just before them.
    const out = layoutBadges(
      [
        { x: 200, y: 80, n: 5 },
        { x: 201, y: 80, n: 4 },
        { x: 200, y: 80, n: 3 },
        { x: 195, y: 80, n: 9 },
        { x: 400, y: 80, n: 10 },
      ],
      r,
      [],
      0,
      500,
    );
    const row = out.filter((b) => b.ax !== undefined);
    expect(row.map((b) => b.n)).toEqual([3, 4, 5, 9]);
    expect(row.map((b) => b.x)).toEqual(row.map((b) => b.x).sort((a, b) => a - b));
    expect(out.find((b) => b.n === 10)).toEqual({ x: 400, y: 80, n: 10 });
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

describe("moveOffLines", () => {
  const r = 8;
  const bounds = { x: 0, y: 0, w: 500, h: 300 };
  // A line along y = 100, which badge 2 does not belong to.
  const line = { x0: 0, y0: 100, x1: 500, y1: 100 };
  const crossed = (b: Box, n: number) => n === 2 && segmentHitsBox(line, b);

  it("moves a badge off a line it does not belong to, with a leader back to its event", () => {
    const out = moveOffLines(
      [
        { x: 200, y: 100, n: 2 },
        { x: 300, y: 100, n: 3 },
      ],
      r,
      crossed,
      bounds,
    );
    const moved = out.find((b) => b.n === 2);
    expect(moved?.ax).toBe(200);
    expect(moved?.ay).toBe(100);
    expect(segmentHitsBox(line, { x: (moved?.x ?? 0) - r, y: (moved?.y ?? 0) - r, w: 2 * r, h: 2 * r })).toBe(false);
    // A badge that is not crossed stays on its event.
    expect(out.find((b) => b.n === 3)).toEqual({ x: 300, y: 100, n: 3 });
  });
});
