import { describe, expect, it } from "vitest";
import { EventKind, MsgKind, SwitchState } from "../../gen/constants.ts";
import { formatAxisPoint, formatAxisTime, formatSpan, niceStep, timeTicks } from "./axis.ts";
import { paymentFit, wholeFit } from "./fit.ts";
import { LabelPlacer, clampInto, overlaps } from "./labels.ts";
import { FIT_ZOOM, MAX_ZOOM, MIN_ZOOM, TimelineViewport, seqRange, zoomStep } from "./viewport.ts";
import { TimeWarp } from "./warp.ts";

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

  it("gives a narrow window one tick as round as it allows, never a finer step than half its length", () => {
    // 2.22 s to 2.36 s over 40 px: no multiple of a step 30 px apart falls in it, so one tick at 0.1 s.
    const narrow = timeTicks(2220 * MS, 2360 * MS, (140 * MS) / 40, 120, 1, 30, 3 * S);
    expect(narrow.ticks.map((t) => t.ns)).toEqual([2300 * MS]);
    // 2.301 s to 2.309 s: the coarsest step down to half of it is 5 ms, so "2.305", not a millisecond tick.
    const tiny = timeTicks(2301 * MS, 2309 * MS, (8 * MS) / 20, 120, 1, 30, 3 * S);
    expect(tiny.ticks.map((t) => t.ns)).toEqual([2305 * MS]);
  });

  it("formats a point in the ruler's unit and a span to about two digits", () => {
    expect(formatAxisPoint(358.998 * MS, 1.4 * S)).toBe("0.359 s");
    expect(formatAxisPoint(46.346 * MS, 75 * MS)).toBe("46.346 ms");
    expect(formatSpan(1956 * MS)).toBe("2.0 s");
    expect(formatSpan(447 * MS)).toBe("0.45 s");
    expect(formatSpan(36.2 * MS)).toBe("36 ms");
    expect(formatSpan(4.24 * MS)).toBe("4.2 ms");
  });
});

describe("an axis with breaks", () => {
  const warp = new TimeWarp(
    [
      { from: 100 * MS, to: 2 * S },
      { from: 2.05 * S, to: 3 * S },
    ],
    5 * MS,
  );

  it("is linear outside its breaks, compresses each break to its width, and inverts", () => {
    expect(warp.u(50 * MS)).toBe(50 * MS);
    expect(warp.u(2 * S) - warp.u(100 * MS)).toBeCloseTo(5 * MS);
    expect(warp.u(2.05 * S) - warp.u(2 * S)).toBeCloseTo(50 * MS);
    expect(warp.u(3 * S) - warp.u(2.05 * S)).toBeCloseTo(5 * MS);
    let last = -Infinity;
    for (let t = 0; t <= 4 * S; t += 7 * MS) {
      const u = warp.u(t);
      expect(u).toBeGreaterThan(last);
      last = u;
      expect(warp.t(u)).toBeCloseTo(t, 0);
    }
    expect(warp.breakAt(1 * S)).toEqual(warp.breaks[0]);
    expect(warp.breakAt(2.02 * S)).toBeNull();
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

describe("fitting a payment or a freeze-frame", () => {
  // Event times: a payment whose hops take 3 ms and whose deadline fires 2 s later.
  const times = [10 * S, 10 * S + 3 * MS, 10 * S + 6 * MS, 12 * S, 12 * S + 3 * MS];
  const model = { timeOf: (seq: number) => times[seq - 1] ?? 0 };

  it("fits a whole payment with its idle gap cut by an axis break, so both bursts get room", () => {
    // Seq 4 is a timer firing 2 s after the exchange; the rest are sends.
    const source = { decoder: { kind: (s: number) => (s === 4 ? EventKind.EvTimer : EventKind.EvSend) }, timeOf: model.timeOf };
    const fit = wholeFit(source, [1, 2, 3, 4, 5], 1000);
    if (fit === null) throw new Error("no fit");
    expect(fit.warp.breaks).toHaveLength(1);
    const b = fit.warp.breaks[0];
    expect(b?.from).toBeGreaterThan(10 * S + 6 * MS);
    expect(b?.to).toBeLessThan(12 * S);
    const v = new TimelineViewport(fit.warp.u(0), fit.warp.u(20 * S));
    v.setWidth(1000);
    v.fit(fit.from, fit.to);
    // The payment's first and last events 2% of the plot in from its edges: a payment's view keeps narrow margins, so
    // its segments have the room for labels that start at their senders.
    expect(v.x(fit.warp.u(10 * S))).toBeCloseTo(20, 0);
    // The last, a send, with the room for its label after it: at most 2% in from the right edge.
    expect(v.x(fit.warp.u(12 * S + 3 * MS))).toBeLessThanOrEqual(980.5);
    expect(v.x(fit.warp.u(12 * S + 3 * MS))).toBeGreaterThan(900);
    // Each burst spans a readable width: its 3 ms hops are tens of pixels apart, not one.
    expect(v.x(fit.warp.u(10 * S + 3 * MS)) - v.x(fit.warp.u(10 * S))).toBeGreaterThan(50);
    expect(v.x(fit.warp.u(12 * S + 3 * MS)) - v.x(fit.warp.u(12 * S))).toBeGreaterThan(50);
    expect(wholeFit(source, [], 1000)).toBeNull();
  });

  it("leaves room after a window that ends as two messages leave one lane at once", () => {
    // Groups 100 ms apart, each as the switch's exchange reads at CREDIT_POSTED: four messages 2 ms apart, then
    // StatusReply and DebitCommit at one instant, and 0.1 ms later a state change whose chip the window has no room
    // for, so the window around the second of the two sends ends with them.
    const group = [0, 2, 4, 6, 8, 8, 8.1];
    const kinds = [MsgKind.MsgCreditReply, MsgKind.MsgCancelReply, MsgKind.MsgCommitReply, MsgKind.MsgCreditCancel, MsgKind.MsgStatusReply, MsgKind.MsgDebitCommit];
    const n = group.length * 8;
    const at = (s: number) => Math.floor((s - 1) / group.length) * 100 * MS + (group[(s - 1) % group.length] ?? 0) * MS;
    const slot = (s: number) => (s - 1) % group.length;
    const source = {
      decoder: {
        kind: (s: number) => (slot(s) === group.length - 1 ? EventKind.EvTransition : EventKind.EvSend),
        msg: (s: number) => kinds[slot(s)] ?? MsgKind.MsgNone,
        stateTo: () => SwitchState.SwitchCreditUncertain,
      },
      timeOf: at,
    };
    const events = Array.from({ length: n }, (_, i) => i + 1);
    const plot = 834;
    const pair = 3 * group.length + 6;
    const fit = paymentFit(source, events, plot, at(pair));
    if (fit?.window === undefined) throw new Error("no window");
    expect(fit.window.last).toBe(pair);
    const v = new TimelineViewport(fit.warp.u(0), fit.warp.u(at(n)));
    v.setWidth(plot);
    v.fit(fit.from, fit.to);
    // Each label starts at the instant both leave: "StatusReply" and "DebitCommit", 11 characters of 7 px and the
    // pill around them, fit between it and the plot's right edge.
    expect(plot - v.x(fit.warp.u(at(pair)))).toBeGreaterThanOrEqual(11 * 7 + 8);
  });

  it("keeps an evenly spread payment on a linear axis", () => {
    const even = { decoder: { kind: () => EventKind.EvSend }, timeOf: (s: number) => s * 3 * MS };
    expect(wholeFit(even, [1, 2, 3, 4, 5, 6, 7, 8], 1000)?.warp.breaks).toEqual([]);
  });

  it("orders the times of a range's ends", () => {

    expect(seqRange(model, { from: 1, to: 5 })).toEqual([10 * S, 12 * S + 3 * MS]);
    expect(seqRange(model, { from: 4, to: 2 })).toEqual([10 * S + 3 * MS, 12 * S]);
  });

  it("shows the first and last event of the range at the default zoom", () => {
    const v = new TimelineViewport(0, 20 * S);
    v.setWidth(1000);
    const [a, b] = seqRange(model, { from: 1, to: 5 });
    v.fit(a, b);
    for (const t of times) {
      expect(v.x(t)).toBeGreaterThan(0);
      expect(v.x(t)).toBeLessThan(1000);
    }
  });
});

