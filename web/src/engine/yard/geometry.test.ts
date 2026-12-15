import { describe, expect, it } from "vitest";
import { NodeID, stateNames } from "../../gen/constants.ts";
import { diagramEdges, diagramNodes } from "../model/stateDiagram.ts";
import { overlaps, type Box } from "../geometry.ts";
import { ADVANCE_PX, CAR_H, CAR_W, KEY_W, WIDE_MIN, layoutYard, textWidth, type Point, type YardGeometry, type YardSpec } from "./geometry.ts";
import { YARD_SIZES } from "./sizes.ts";

const BANK1 = NodeID.FirstBank;
const BANK2 = NodeID.FirstBank + 1;

function spec(width: number, banks: readonly number[]): YardSpec {
  return {
    banks,
    plates: [
      { node: NodeID.NodeClient, name: "client", role: "", signals: 0 },
      { node: NodeID.NodePSP, name: "psp", role: "payer PSP", signals: 1 },
      { node: NodeID.NodeSwitch, name: "switch", role: "", signals: 0 },
      // In the payment's station order: banks in bank order, whichever pays (paymentStations).
      ...[...banks]
        .sort((a, b) => a - b)
        .map((b) => ({
          node: b,
          name: `bank${String(b - NodeID.FirstBank + 1)}`,
          role: banks.length === 1 ? "payer and payee bank" : b === banks[0] ? "payer bank" : "payee bank",
          signals: banks.length === 1 ? 2 : 1,
        })),
    ],
    width,
  };
}

const inside = (g: YardGeometry, b: Box) => b.x >= 0 && b.y >= 0 && b.x + b.w <= g.width && b.y + b.h <= g.height;
const near = (p: Point, b: Box) => p.x >= b.x - 1 && p.x <= b.x + b.w + 1 && p.y >= b.y - 1 && p.y <= b.y + b.h + 1;

const cases = YARD_SIZES.flatMap((s) => [
  { name: `${s.name} px, two banks`, width: s.width, banks: [BANK1, BANK2] },
  { name: `${s.name} px, bank2 pays bank1`, width: s.width, banks: [BANK2, BANK1] },
  { name: `${s.name} px, one bank`, width: s.width, banks: [BANK1] },
]);

describe.each(cases)("the yard at $name", ({ width, banks }) => {
  const s = spec(width, banks);
  const g = layoutYard(s);

  it("is wide from WIDE_MIN and tall below it, as wide as asked", () => {
    expect(g.orientation).toBe(width >= WIDE_MIN ? "wide" : "tall");
    expect(g.width).toBe(width);
    if (g.orientation === "wide") expect(g.height).toBe(340);
  });

  it("places one plate per station, in the spec's order, apart and inside the canvas", () => {
    expect(g.plates.map((p) => p.node)).toEqual(s.plates.map((p) => p.node));
    const boxes: Box[] = [];
    for (const [i, p] of g.plates.entries()) {
      expect(p.signals).toHaveLength(s.plates[i]?.signals ?? 0);
      expect(p.manifest !== null).toBe(banks.includes(p.node));
      const own = [p.box, ...p.signals, p.tag, ...(p.manifest === null ? [] : [p.manifest])];
      for (const b of own) expect(inside(g, b), `plate ${String(p.node)}`).toBe(true);
      boxes.push(...own);
    }
    for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) expect(overlaps(a, b)).toBe(false);
  });

  it("keeps a corner free for the key's control, clear of everything the yard draws", () => {
    expect(inside(g, g.key)).toBe(true);
    // Wide enough for its words from a tablet up; a phone's says less.
    if (width >= 700) expect(g.key.w).toBe(KEY_W);
    expect(g.key.w).toBeGreaterThanOrEqual(64);
    const drawn: Box[] = [
      g.alarm,
      g.phase,
      g.weighbridge,
      ...g.plates.flatMap((p) => [p.box, ...p.signals, p.tag, ...(p.manifest === null ? [] : [p.manifest])]),
      ...g.links.flatMap((l) => [...l.slots, ...(l.loop === null ? [] : [l.loop]), l.note, l.clamp.box]),
      ...g.junction.nodes.map((n) => n.box),
    ];
    for (const b of drawn) expect(overlaps(b, g.key), JSON.stringify(b)).toBe(false);
    // No track or route line runs under it.
    const lines = [...g.junction.edges, ...g.links.flatMap((l) => l.track.slice(1).map((to, i) => ({ from: l.track[i] ?? to, to })))];
    for (const e of lines) {
      const seg = { x: Math.min(e.from.x, e.to.x), y: Math.min(e.from.y, e.to.y), w: Math.abs(e.to.x - e.from.x) + 1, h: Math.abs(e.to.y - e.from.y) + 1 };
      expect(overlaps(seg, g.key), JSON.stringify(e)).toBe(false);
    }
  });

  it("keeps each buffer stop's clamp clear of every car place and a car's arrowhead", () => {
    // The arrowhead a car draws beyond its leading edge (renderer.ts HEAD).
    const head = 5;
    // Only a bank keeps tombstones, so only a link into a bank has a clamp.
    for (const l of g.links.filter((x) => banks.includes(x.down))) {
      expect(inside(g, l.clamp.box), `link ${String(l.link)}`).toBe(true);
      for (const c of [...l.slots, ...(l.loop === null ? [] : [l.loop])]) {
        const grown = { x: c.x - head, y: c.y - head, w: c.w + 2 * head, h: c.h + 2 * head };
        expect(overlaps(grown, l.clamp.box), `link ${String(l.link)}: a car place over the clamp`).toBe(false);
      }
    }
  });

  it("joins each station to the one before it on the way from the client, with room for cars", () => {
    const plate = (n: number) => g.plates.find((p) => p.node === n)?.box;
    expect(g.links.map((l) => l.down)).toEqual(s.plates.slice(1).map((p) => p.node));
    // A car's link id (PaymentModel.links) indexes the links, whichever bank pays.
    expect(g.links.map((l) => l.link)).toEqual(g.links.map((_, i) => i));
    for (const l of g.links) {
      const up = plate(l.up);
      const down = plate(l.down);
      if (up === undefined || down === undefined) throw new Error(`link ${String(l.link)} has no plates`);
      expect(near(l.upEnd, up), `link ${String(l.link)} up end`).toBe(true);
      expect(near(l.downEnd, down), `link ${String(l.link)} down end`).toBe(true);
      expect(l.request.length).toBe(l.track.length);
      expect(l.reply.length).toBe(l.track.length);
      expect(l.slots.length).toBeGreaterThanOrEqual(1);
      const places = [...l.slots, ...(l.loop === null ? [] : [l.loop])];
      for (const c of places) {
        expect(c.w).toBe(CAR_W);
        expect(c.h).toBe(CAR_H);
        expect(inside(g, c)).toBe(true);
        for (const p of g.plates) expect(overlaps(c, p.box)).toBe(false);
      }
      for (const [i, a] of places.entries()) for (const b of places.slice(i + 1)) expect(overlaps(a, b)).toBe(false);
      expect(inside(g, l.note)).toBe(true);
    }
  });

  it("puts the payer bank left of the payee bank in a wide yard", () => {
    if (g.orientation !== "wide" || banks.length < 2) return;
    const x = (n: number) => g.plates.find((p) => p.node === n)?.box.x ?? 0;
    expect(x(banks[0] ?? 0)).toBeLessThan(x(NodeID.NodeSwitch));
    expect(x(banks[1] ?? 0)).toBeGreaterThan(x(NodeID.NodeSwitch));
  });

  it("draws the switch's route with one place per state and one line per transition", () => {
    const j = g.junction;
    expect(j.nodes.map((n) => n.state)).toEqual(diagramNodes.map((n) => n.state));
    expect(j.edges).toHaveLength(diagramEdges.length);
    expect(inside(g, j.box)).toBe(true);
    for (const n of j.nodes) {
      expect(inside(g, n.box)).toBe(true);
      // Each name whole on one line, never broken inside it, in the junction's type.
      expect(n.lines).toHaveLength(1);
      expect(n.lines[0]).toBe(stateNames[n.state]);
      expect(Math.max(...n.lines.map((l) => l.length)) * j.advance).toBeLessThanOrEqual(n.box.w);
      expect(j.fontPx).toBeGreaterThanOrEqual(8);
    }
    for (const [i, a] of j.nodes.entries()) for (const b of j.nodes.slice(i + 1)) expect(overlaps(a.box, b.box)).toBe(false);
  });

  it("keeps the panel's boards apart and inside the canvas", () => {
    const boards = [g.alarm, g.phase, g.weighbridge];
    for (const b of boards) expect(inside(g, b)).toBe(true);
    for (const [i, a] of boards.entries()) for (const b of boards.slice(i + 1)) expect(overlaps(a, b)).toBe(false);
  });
});

describe("textWidth", () => {
  it("advances a fixed width per character", () => {
    expect(textWidth(0)).toBe(0);
    expect(textWidth(18)).toBe(18 * ADVANCE_PX);
  });
});

describe("the tall yard", () => {
  it("grows with the stations it stacks", () => {
    expect(layoutYard(spec(338, [BANK1, BANK2])).height).toBeGreaterThan(340);
  });
});
