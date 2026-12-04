import { describe, expect, it } from "vitest";
import { formatAxisTime, niceStep, timeTicks } from "./axis.ts";
import { LabelPlacer, clampInto, overlaps } from "./labels.ts";
import { FIT_ZOOM, MAX_ZOOM, MIN_ZOOM, READABLE_HOP_PX, TimelineViewport, paymentWindow, zoomStep } from "./viewport.ts";

const MS = 1_000_000;
const S = 1_000_000_000;

describe("time axis ticks", () => {
  it("picks 1, 2, or 5 times a power of ten", () => {
    expect(niceStep(1)).toBe(1);
    expect(niceStep(3)).toBe(5);
    expect(niceStep(7)).toBe(10);
    expect(niceStep(1.2 * MS)).toBe(2 * MS);
    expect(niceStep(2.5 * MS)).toBe(5 * MS);
    expect(niceStep(450 * MS)).toBe(500 * MS);
  });

  it("places round ticks that never repeat, across scales from microseconds to seconds", () => {
    const windows: [number, number, number][] = [
      [10_489.3 * MS, 10_737.8 * MS, 0.2 * MS],
      [2.0031 * S, 2.0049 * S, 1500],
      [0, 3.2 * S, 2.7 * MS],
      [999 * MS, 1001 * MS, 1000],
      [123_456, 123_999, 1],
    ];
    for (const [from, to, nsPerPx] of windows) {
      const { step, ticks } = timeTicks(from, to, nsPerPx, 120);
      expect(ticks.length).toBeGreaterThan(0);
      const labels = ticks.map((t) => t.label);
      expect(new Set(labels).size, labels.join(" ")).toBe(labels.length);
      for (const t of ticks) {
        expect(Number.isInteger(Math.round(t.ns / step))).toBe(true);
        expect(Math.abs(t.ns / step - Math.round(t.ns / step))).toBeLessThan(1e-6);
        expect(t.ns).toBeGreaterThanOrEqual(from);
        expect(t.ns).toBeLessThanOrEqual(to);
      }
      // Neighbouring ticks are at least the requested gap apart on screen.
      expect(step / nsPerPx).toBeGreaterThanOrEqual(120);
    }
  });

  it("labels in one unit with just enough decimals", () => {
    const { ticks } = timeTicks(10_480 * MS, 10_520 * MS, 0.1 * MS, 100);
    expect(ticks.map((t) => t.label).slice(0, 3)).toEqual(["10.48 s", "10.49 s", "10.50 s"]);
    expect(formatAxisTime(1500 * MS, 500 * MS)).toBe("1.5 s");
    expect(formatAxisTime(2 * MS, MS)).toBe("2 ms");
    expect(formatAxisTime(2.25 * MS, 0.05 * MS)).toBe("2.25 ms");
    expect(formatAxisTime(750, 50)).toBe("750 ns");
    expect(formatAxisTime(0, 5 * MS, 3 * S)).toBe("0.000 s");
  });

  it("returns no ticks for an empty or inverted window", () => {
    expect(timeTicks(10, 5, 1, 100).ticks).toEqual([]);
  });
});

describe("label placement", () => {
  const bounds = { x: 0, y: 0, w: 300, h: 100 };

  it("never places two labels over each other", () => {
    const p = new LabelPlacer(bounds);
    const placed = [];
    for (let i = 0; i < 40; i++) {
      const x = (i * 37) % 260;
      const b = p.place([
        { x, y: 10, w: 60, h: 14 },
        { x, y: 30, w: 60, h: 14 },
        { x: x + 20, y: 50, w: 60, h: 14 },
      ]);
      if (b !== null) placed.push(b);
    }
    expect(placed.length).toBeGreaterThan(3);
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        const a = placed[i];
        const b = placed[j];
        if (a !== undefined && b !== undefined) expect(overlaps(a, b)).toBe(false);
      }
    }
  });

  it("falls back to later candidates, avoids blocked boxes, and stays in bounds", () => {
    const p = new LabelPlacer(bounds);
    p.block({ x: 0, y: 0, w: 100, h: 20 });
    expect(p.place([{ x: 10, y: 5, w: 40, h: 10 }, { x: 10, y: 40, w: 40, h: 10 }])).toEqual({ x: 10, y: 40, w: 40, h: 10 });
    expect(p.place([{ x: 280, y: 60, w: 40, h: 10 }])).toBeNull();
    expect(p.count).toBe(2);
  });

  it("clamps a chip inside the plot so it is never cut at an edge", () => {
    expect(clampInto(290, 80, 0, 300)).toBe(220);
    expect(clampInto(-15, 80, 0, 300)).toBe(0);
    expect(clampInto(100, 80, 0, 300)).toBe(100);
    expect(clampInto(5, 400, 0, 300)).toBe(0);
  });
});

describe("TimelineViewport", () => {
  it("fits a range with a margin on each side", () => {
    const v = new TimelineViewport(0, 10 * S);
    v.setWidth(1000);
    v.fit(2 * S, 3 * S);
    expect(v.zoom).toBe(FIT_ZOOM);
    expect(v.x(2 * S)).toBeGreaterThan(0);
    expect(v.x(3 * S)).toBeLessThan(1000);
    expect(v.x(2 * S)).toBeCloseTo(1000 - v.x(3 * S), 6);
    expect(v.x(2 * S)).toBeCloseTo(60, 6);
  });

  it("zooms around an anchor and returns to the fitted scale", () => {
    const v = new TimelineViewport(0, 10 * S);
    v.setWidth(1000);
    v.fit(2 * S, 3 * S);
    const fitted = v.nsPerPx;
    const at = v.time(250);
    v.setZoom(FIT_ZOOM * 4, 250);
    expect(v.nsPerPx).toBeCloseTo(fitted / 4, 6);
    expect(v.time(250)).toBeCloseTo(at, 0);
    v.setZoom(FIT_ZOOM, 250);
    expect(v.nsPerPx).toBeCloseTo(fitted, 6);
  });

  it("keeps a fitted payment in view when the plot is resized", () => {
    const v = new TimelineViewport(0, 10 * S);
    v.setWidth(1000);
    v.fit(2 * S, 3 * S);
    v.setWidth(500);
    expect(v.x(2 * S)).toBeCloseTo(30, 6);
    expect(v.x(3 * S)).toBeCloseTo(470, 6);
  });

  it("pans by drag distance and stops near the ends of the run", () => {
    const v = new TimelineViewport(0, 10 * S);
    v.setWidth(1000);
    v.fit(2 * S, 3 * S);
    const t0 = v.t0;
    v.panBy(100);
    expect(v.t0).toBeCloseTo(t0 - 100 * v.nsPerPx, 0);
    v.panBy(1e9);
    expect(v.t0).toBeGreaterThanOrEqual(-v.spanNs / 2 - 1);
  });

  it("brings the playhead into view only when it leaves the window", () => {
    const v = new TimelineViewport(0, 10 * S);
    v.setWidth(1000);
    v.fit(2 * S, 3 * S);
    expect(v.ensureVisible(2.5 * S)).toBe(false);
    expect(v.ensureVisible(6 * S)).toBe(true);
    expect(v.x(6 * S)).toBeCloseTo(350, 6);
  });

  it("steps the zoom level within its bounds", () => {
    expect(zoomStep(FIT_ZOOM, 1)).toBe(FIT_ZOOM * 1.5);
    expect(zoomStep(FIT_ZOOM, -1)).toBe(FIT_ZOOM / 1.5);
    expect(zoomStep(MAX_ZOOM, 1)).toBe(MAX_ZOOM);
    expect(zoomStep(MIN_ZOOM, -1)).toBe(MIN_ZOOM);
  });
});

describe("paymentWindow", () => {
  it("fits the whole payment when its hops are long enough to label", () => {
    // 1 s payment, 50 ms hops on 1000 px: a hop is about 44 px at full fit.
    expect(paymentWindow(0, 0.2 * S, 0, 50 * MS, 1000)).toEqual([0, 0.2 * S]);
    expect(paymentWindow(0, S, 0, 0, 1000)).toEqual([0, S]);
  });

  it("zooms to a readable window around the playhead when hops are short", () => {
    // 3 ms hops inside a 2 s payment.
    const [a, b] = paymentWindow(10 * S, 12 * S, 10.5 * S, 3 * MS, 1000);
    const usable = 1000 * 0.88;
    expect(((3 * MS) / (b - a)) * usable).toBeCloseTo(READABLE_HOP_PX, 6);
    expect(a).toBeLessThan(10.5 * S);
    expect(b).toBeGreaterThan(10.5 * S);
    expect(10.5 * S - a).toBeCloseTo((b - a) * 0.35, 0);
  });

  it("keeps the window inside the payment", () => {
    const [a] = paymentWindow(10 * S, 12 * S, 10 * S, 3 * MS, 1000);
    expect(a).toBe(10 * S);
    const [, b] = paymentWindow(10 * S, 12 * S, 12 * S, 3 * MS, 1000);
    expect(b).toBe(12 * S);
  });
});
