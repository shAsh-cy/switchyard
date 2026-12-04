import { describe, expect, it } from "vitest";
import { stateNames } from "../../gen/constants.ts";
import { diagramEdges, diagramNodes } from "./stateDiagram.ts";
import { WIDE_MIN_WIDTH, labelWidth, narrowLayout, overlaps, stateLayoutFor, wideLayout, type Point, type Rect, type StateLayout } from "./stateLayout.ts";

function rectOf(l: StateLayout, state: number): Rect {
  const n = l.nodes.find((x) => x.state === state);
  if (n === undefined) throw new Error(`no node ${String(state)}`);
  return { x1: n.x - l.nodeW / 2, y1: n.y - l.nodeH / 2, x2: n.x + l.nodeW / 2, y2: n.y + l.nodeH / 2 };
}

/** Whether the segment p-q comes within m px of the rectangle. */
function passes(p: Point, q: Point, r: Rect, m: number): boolean {
  for (let i = 1; i < 100; i++) {
    const t = i / 100;
    const x = p.x + (q.x - p.x) * t;
    const y = p.y + (q.y - p.y) * t;
    if (x > r.x1 - m && x < r.x2 + m && y > r.y1 - m && y < r.y2 + m) return true;
  }
  return false;
}

function crossings(l: StateLayout): number {
  const o = (a: Point, b: Point, c: Point) => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
  let n = 0;
  l.edges.forEach((e, i) => {
    for (const f of l.edges.slice(i + 1)) {
      if (o(e.p, e.q, f.p) * o(e.p, e.q, f.q) < 0 && o(f.p, f.q, e.p) * o(f.p, f.q, e.q) < 0) n++;
    }
  });
  return n;
}

describe.each([
  ["wide", wideLayout, 1],
  ["narrow", narrowLayout, 1],
] as const)("the %s state machine drawing", (_, l, maxCrossings) => {
  it("draws every state and every transition", () => {
    expect(l.nodes.map((n) => n.state).sort()).toEqual(diagramNodes.map((n) => n.state).sort());
    expect(l.edges.map((e) => `${String(e.from)}-${String(e.to)}`)).toEqual(diagramEdges.map((e) => `${String(e.from)}-${String(e.to)}`));
  });

  it("fits every state name in its box", () => {
    for (const n of l.nodes) {
      expect(labelWidth(stateNames[n.state] ?? "", l.nodeFont)).toBeLessThanOrEqual(l.nodeW);
    }
  });

  it("routes no transition through a state it does not join", () => {
    for (const e of l.edges) {
      for (const n of l.nodes) {
        if (n.state === e.from || n.state === e.to) continue;
        expect(passes(e.p, e.q, rectOf(l, n.state), 4), `${e.label} passes ${stateNames[n.state] ?? ""}`).toBe(false);
      }
    }
  });

  it("keeps labels off the states, off each other, and inside the drawing", () => {
    l.edges.forEach((e, i) => {
      expect(e.box.x1).toBeGreaterThanOrEqual(0);
      expect(e.box.x2).toBeLessThanOrEqual(l.width);
      for (const n of l.nodes) expect(overlaps(e.box, rectOf(l, n.state)), `${e.label} on ${stateNames[n.state] ?? ""}`).toBe(false);
      for (const f of l.edges.slice(i + 1)) expect(overlaps(e.box, f.box), `${e.label} on ${f.label}`).toBe(false);
    });
  });

  it("crosses transitions at most once", () => {
    expect(crossings(l)).toBeLessThanOrEqual(maxCrossings);
  });

  it("uses legible type", () => {
    expect(l.labelFont).toBeGreaterThanOrEqual(11);
    expect(l.nodeFont).toBeGreaterThanOrEqual(12);
  });
});

describe("stateLayoutFor", () => {
  it("fits the narrow drawing on a 360 px phone and keeps the wide one for wide or unknown containers", () => {
    // 360 px less the page gutter (12 px) and the card padding (16 px) on each side.
    expect(narrowLayout.width).toBeLessThanOrEqual(360 - 2 * 12 - 2 * 16);
    expect(stateLayoutFor(296)).toBe(narrowLayout);
    expect(stateLayoutFor(WIDE_MIN_WIDTH - 1)).toBe(narrowLayout);
    expect(stateLayoutFor(WIDE_MIN_WIDTH)).toBe(wideLayout);
    expect(stateLayoutFor(0)).toBe(wideLayout);
  });
});
