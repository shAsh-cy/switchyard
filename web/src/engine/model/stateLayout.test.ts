import { describe, expect, it } from "vitest";
import { stateNames } from "../../gen/constants.ts";
import { diagramEdges, diagramNodes } from "./stateDiagram.ts";
import { LABEL_GAP, NUMBER_GAP, NUMBER_SIZE, WIDE_MIN_WIDTH, gapToSegment, grow, labelWidth, narrowLayout, overlaps, segmentHitsRect, stateLayoutFor, wideLayout, type Point, type Rect, type StateLayout } from "./stateLayout.ts";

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
      expect(e.box.y1).toBeGreaterThanOrEqual(0);
      expect(e.box.y2).toBeLessThanOrEqual(l.height);
      for (const n of l.nodes) expect(overlaps(e.box, rectOf(l, n.state)), `${e.label} on ${stateNames[n.state] ?? ""}`).toBe(false);
      // Clear space between labels, so their halos never touch.
      for (const f of l.edges.slice(i + 1)) expect(overlaps(grow(e.box, LABEL_GAP), f.box), `${e.label} on ${f.label}`).toBe(false);
    });
  });

  it("crosses no line with a label, its own line included", () => {
    for (const e of l.edges) {
      for (const f of l.edges) expect(segmentHitsRect(f.p, f.q, e.box), `${e.label} on the line of ${f.label}`).toBe(false);
    }
  });

  it("numbers every transition, with its label after the number unless the drawing is numbered only, in a box of their size", () => {
    l.edges.forEach((e, i) => {
      expect(e.n).toBe(i + 1);
      expect(e.text).toBe(l.numbered ? null : e.label);
      expect(e.box.x2 - e.box.x1).toBeCloseTo(l.numbered ? NUMBER_SIZE : NUMBER_SIZE + NUMBER_GAP + labelWidth(e.label, l.labelFont));
      // The number's circle starts the box; the label, when drawn, ends it.
      expect(e.number.x - NUMBER_SIZE / 2).toBeCloseTo(e.box.x1);
      if (e.labelAt !== null) expect(e.labelAt.x + labelWidth(e.label, l.labelFont) / 2).toBeCloseTo(e.box.x2);
    });
  });

  it("sets each label nearer its own transition's line than any other's", () => {
    for (const e of l.edges) {
      const own = gapToSegment(e.box, e.p, e.q);
      for (const f of l.edges) if (f !== e) expect(gapToSegment(e.box, f.p, f.q), `${e.label} nearer ${f.label}`).toBeGreaterThanOrEqual(own);
    }
  });

  it("crosses transitions at most once", () => {
    expect(crossings(l)).toBeLessThanOrEqual(maxCrossings);
  });

  it("uses legible type", () => {
    expect(l.labelFont).toBeGreaterThanOrEqual(11);
    expect(l.nodeFont).toBeGreaterThanOrEqual(12);
  });
});

/**
 * The container width of the diagram at a viewport width: the page gutter
 * (12 px below 640 px, 16 px above) and the card padding (16 px), each side;
 * the page is at most 1440 px wide.
 */
function containerAt(viewport: number): number {
  const gutter = viewport < 640 ? 12 : 16;
  return Math.min(viewport, 1440) - 2 * gutter - 2 * 16;
}

describe.each([360, 390, 1366, 1440])("the state machine at a %i px viewport", (viewport) => {
  const l = stateLayoutFor(containerAt(viewport));

  it("fits the container and keeps every label clear of every other label, line, and state", () => {
    expect(l.variant).toBe(viewport < WIDE_MIN_WIDTH ? "narrow" : "wide");
    if (l.variant === "narrow") expect(l.width).toBeLessThanOrEqual(containerAt(viewport));
    l.edges.forEach((e, i) => {
      for (const f of l.edges) expect(segmentHitsRect(f.p, f.q, e.box), `${e.label} crosses ${f.label}`).toBe(false);
      for (const f of l.edges.slice(i + 1)) expect(overlaps(e.box, f.box), `${e.label} on ${f.label}`).toBe(false);
      for (const n of l.nodes) expect(overlaps(e.box, rectOf(l, n.state))).toBe(false);
    });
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
