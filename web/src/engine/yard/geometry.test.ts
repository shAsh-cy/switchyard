import { describe, expect, it } from "vitest";
import { NodeID, SwitchState, stateNames } from "../../gen/constants.ts";
import { diagramEdges, diagramNodes } from "../model/stateDiagram.ts";
import { overlaps, type Box } from "../geometry.ts";
import { ARROW_HALF, ARROW_L, COMMITTED, DESK_TYPE, HEAD_ROOM, KEY_W, PLATE_PAD, SECTION_GAP, TRACK_OFFSET, WIDE_MIN, layoutYard, textWidth, wrapRole, type Point, type YardGeometry, type YardSpec } from "./geometry.ts";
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
    // A wide yard leaves room under it at 1366 x 768 for its caption and the transport (e2e/yard.spec.ts).
    if (g.orientation === "wide") expect(g.height).toBeLessThanOrEqual(380);
  });

  it("writes no label under 12 px and no station name under 14 px from a tablet up", () => {
    if (width < 600) return;
    expect(g.type.font).toBeGreaterThanOrEqual(12);
    expect(g.type.route).toBeGreaterThanOrEqual(12);
    expect(g.type.name).toBeGreaterThanOrEqual(14);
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
      ...(g.phase === null ? [] : [g.phase]),
      g.weighbridge,
      ...g.plates.flatMap((p) => [p.box, ...p.signals, p.tag, ...(p.manifest === null ? [] : [p.manifest])]),
      ...g.links.flatMap((l) => [...l.slots, l.note, l.clamp.box]),
      ...g.junction.nodes.map((n) => n.box),
      g.junction.box,
    ];
    for (const b of drawn) expect(overlaps(b, g.key), JSON.stringify(b)).toBe(false);
    // No track or route line runs under it.
    const lines = [...g.junction.edges.flatMap((e) => e.path.slice(1).map((to, i) => ({ from: e.path[i] ?? to, to }))), ...g.links.flatMap((l) => l.track.slice(1).map((to, i) => ({ from: l.track[i] ?? to, to })))];
    for (const e of lines) {
      const seg = { x: Math.min(e.from.x, e.to.x), y: Math.min(e.from.y, e.to.y), w: Math.abs(e.to.x - e.from.x) + 1, h: Math.abs(e.to.y - e.from.y) + 1 };
      expect(overlaps(seg, g.key), JSON.stringify(e)).toBe(false);
    }
  });

  it("writes each station's name and role whole on its nameplate, the role on two lines only where one does not fit", () => {
    for (const p of g.plates) {
      const sp = s.plates.find((q) => q.node === p.node);
      expect(p.role.join(" ")).toBe(sp?.role ?? "");
      const w = Math.max((sp?.name.length ?? 0) * g.type.nameAdvance, ...p.role.map((l) => l.length * g.type.advance));
      expect(w, `plate ${String(p.node)}`).toBeLessThanOrEqual(p.box.w - 2 * PLATE_PAD);
      expect(g.type.nameLine + p.role.length * g.type.line).toBeLessThanOrEqual(p.box.h - 2);
      if (p.role.length > 1) expect(banks).toEqual([p.node]);
    }
  });

  it("gives each bank's commit its word by the lock or over the clamp's label, clear of everything else", () => {
    expectCommittedClear(g, banks);
  });

  it("keeps each buffer stop's clamp clear of every car place and a car's arrowhead", () => {
    // The arrowhead a car draws beyond its leading edge (renderer.ts HEAD).
    const head = 5;
    // Only a bank keeps tombstones, so only a link into a bank has a clamp.
    for (const l of g.links.filter((x) => banks.includes(x.down))) {
      expect(inside(g, l.clamp.box), `link ${String(l.link)}`).toBe(true);
      for (const c of l.slots) {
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
      // Two cars on every link, as no bundled story has more on one link at once: a bank paying itself too, whose long
      // role ("payer and payee bank") takes two lines where one would leave its link a single car place.
      expect(l.slots.length).toBeGreaterThanOrEqual(2);
      const places = l.slots;
      for (const c of places) {
        expect(c.w).toBe(g.car.w);
        expect(c.h).toBe(g.car.h);
        expect(inside(g, c)).toBe(true);
        for (const p of g.plates) expect(overlaps(c, p.box)).toBe(false);
      }
      for (const [i, a] of places.entries()) for (const b of places.slice(i + 1)) expect(overlaps(a, b)).toBe(false);
      expect(inside(g, l.note)).toBe(true);
      // Each section stops short of the plates at its ends, so its ends show.
      const start = l.request[0];
      const along = Math.hypot((start?.x ?? 0) - l.upEnd.x, (start?.y ?? 0) - l.upEnd.y);
      expect(along).toBeGreaterThan(TRACK_OFFSET);
      expect(along).toBeLessThanOrEqual(Math.hypot(TRACK_OFFSET, SECTION_GAP) + 0.01);
    }
  });

  it("puts the payer bank left of the payee bank in a wide yard", () => {
    if (g.orientation !== "wide" || banks.length < 2) return;
    const x = (n: number) => g.plates.find((p) => p.node === n)?.box.x ?? 0;
    expect(x(banks[0] ?? 0)).toBeLessThan(x(NodeID.NodeSwitch));
    expect(x(banks[1] ?? 0)).toBeGreaterThan(x(NodeID.NodeSwitch));
  });

  it("draws the switch's points with one place per state and one track per transition", () => {
    const j = g.junction;
    expect(j.nodes.map((n) => n.state).sort()).toEqual(diagramNodes.map((n) => n.state).sort());
    expect(j.edges).toHaveLength(diagramEdges.length);
    expect(inside(g, j.box)).toBe(true);
    const inPlate = (b: Box) => b.x >= j.box.x && b.y >= j.box.y && b.x + b.w <= j.box.x + j.box.w && b.y + b.h <= j.box.y + j.box.h;
    for (const n of j.nodes) {
      expect(inPlate(n.box), stateNames[n.state]).toBe(true);
      // Each name whole on one line, after its signal head, in the points' type.
      expect(n.lines).toHaveLength(1);
      expect(n.lines[0]).toBe(stateNames[n.state]);
      expect(HEAD_ROOM + Math.max(...n.lines.map((l) => l.length)) * g.type.routeAdvance).toBeLessThanOrEqual(n.box.w);
      expect(g.type.route).toBeGreaterThanOrEqual(8);
    }
    for (const [i, a] of j.nodes.entries()) for (const b of j.nodes.slice(i + 1)) expect(overlaps(a.box, b.box), `${stateNames[a.state] ?? ""} and ${stateNames[b.state] ?? ""}`).toBe(false);
    // Every track runs from its state's place to the next, inside the plate, and clear of every name.
    for (const [i, e] of j.edges.entries()) {
      const d = diagramEdges[i];
      expect(e.path[0]).toEqual(j.nodes.find((n) => n.state === d?.from)?.at);
      expect(e.path.at(-1)).toEqual(j.nodes.find((n) => n.state === d?.to)?.at);
      for (const q of e.path) expect(inPlate({ x: q.x, y: q.y, w: 0, h: 0 })).toBe(true);
      for (const [k, q] of e.path.slice(1).entries()) {
        const a = e.path[k] ?? q;
        const seg = { x: Math.min(a.x, q.x) - 2, y: Math.min(a.y, q.y) - 2, w: Math.abs(q.x - a.x) + 4, h: Math.abs(q.y - a.y) + 4 };
        // A diagonal's bounding box is wider than its line, so only straight runs are checked against the names.
        if (a.x !== q.x && a.y !== q.y) continue;
        for (const n of j.nodes) expect(overlaps(seg, n.box), `${d?.label ?? ""} under ${stateNames[n.state] ?? ""}`).toBe(false);
      }
    }
  });

  it("draws the points under the switch, a third of the yard wide, the main line to COMPLETED", () => {
    const j = g.junction;
    const at = (state: number) => j.nodes.find((n) => n.state === state)?.at ?? { x: 0, y: 0 };
    const main = [SwitchState.SwitchInitiated, SwitchState.SwitchDebitReserved, SwitchState.SwitchCreditPosted, SwitchState.SwitchCompleted].map(at);
    for (const p of main) expect(p.y).toBe(main[0]?.y);
    for (const [i, p] of main.slice(1).entries()) expect(p.x).toBeGreaterThan(main[i]?.x ?? 0);
    // The sidings to FAILED and REVERSED leave the main line.
    expect(at(SwitchState.SwitchFailed).y).toBeGreaterThan(main[0]?.y ?? 0);
    expect(at(SwitchState.SwitchReversed).y).toBeGreaterThan(at(SwitchState.SwitchFailed).y);
    if (g.orientation === "wide") {
      expect((main.at(-1)?.x ?? 0) - (main[0]?.x ?? 0)).toBeGreaterThanOrEqual(width / 3);
      const sw = g.plates.find((p) => p.node === NodeID.NodeSwitch)?.box;
      expect(j.box.y).toBeGreaterThan((sw?.y ?? 0) + (sw?.h ?? 0));
    }
    // At every width the main line runs to COMPLETED (above), and the plate carries its title.
    expect(j.title.lines.join(" ")).toBe("switch points: txn state");
    // A set of points at each state the route can leave more than one way, its normal exit along the main line.
    expect(j.points.map((p) => p.state).sort()).toEqual([SwitchState.SwitchInitiated, SwitchState.SwitchDebitReserved, SwitchState.SwitchCreditUncertain].sort());
    for (const p of j.points) {
      expect(new Set(p.exits).size).toBe(p.exits.length);
      for (const e of p.exits) expect(diagramEdges[e]?.from).toBe(p.state);
    }
  });

  it("lays every leg of the points clear of every signal and name, diagonals too", () => {
    const j = g.junction;
    // A track is 6 px wide (renderer.ts TRACK_W): each point of its centre line stays more than half that from a box.
    const half = 3;
    for (const [i, e] of j.edges.entries()) {
      for (const [k, q] of e.path.slice(1).entries()) {
        const a = e.path[k] ?? q;
        const n = Math.ceil(Math.hypot(q.x - a.x, q.y - a.y) * 2);
        for (let s = 0; s <= n; s++) {
          const x = a.x + ((q.x - a.x) * s) / Math.max(1, n);
          const y = a.y + ((q.y - a.y) * s) / Math.max(1, n);
          for (const b of j.nodes.map((m) => m.box)) {
            const inside = x > b.x - half && x < b.x + b.w + half && y > b.y - half && y < b.y + b.h + half;
            expect(inside, `${diagramEdges[i]?.label ?? ""} at ${x.toFixed(1)},${y.toFixed(1)}`).toBe(false);
          }
        }
      }
    }
  });

  it("writes the main line's signals in state order, over it then under it, and runs the line to COMPLETED's", () => {
    const j = g.junction;
    const main = [SwitchState.SwitchInitiated, SwitchState.SwitchDebitReserved, SwitchState.SwitchCreditPosted, SwitchState.SwitchCompleted].map((s) => j.nodes.find((n) => n.state === s));
    const line = main[0]?.at.y ?? 0;
    // The signal heads, left to right in state order.
    for (const [i, n] of main.slice(1).entries()) expect(n?.box.x).toBeGreaterThan(main[i]?.box.x ?? Infinity);
    // Read over the line, then under it: no name over the line comes after one that is not.
    const over = main.map((n) => (n?.box.y ?? 0) + (n?.box.h ?? 0) <= line);
    expect(over.slice(over.indexOf(false))).not.toContain(true);
    // The line ends at COMPLETED's place, its signal head beside the end.
    const end = Math.max(...j.edges.flatMap((e) => e.path.filter((q) => q.y === line).map((q) => q.x)));
    const done = main[3];
    expect(end).toBe(done?.at.x);
    expect(Math.abs((done?.box.x ?? 0) - end)).toBeLessThanOrEqual(HEAD_ROOM);
  });

  it("puts each arrowhead of a link that bends on its section, on a straight stretch clear of the bend and of the other head", () => {
    // A tall yard's bank links leave the switch's corners and bend down to the banks.
    const bent = g.links.filter((l) => l.track.length > 2);
    if (g.orientation === "tall") expect(bent.length).toBeGreaterThan(0);
    for (const l of bent) {
      for (const [a, section] of [[l.arrows.request, l.request], [l.arrows.reply, l.reply]] as const) {
        // On a stretch of its section, running the way the head points, and clear of the stretch's ends.
        const on = section.slice(1).some((q, i) => {
          const p = section[i] ?? q;
          const len = Math.hypot(q.x - p.x, q.y - p.y);
          const t = ((a.x - p.x) * (q.x - p.x) + (a.y - p.y) * (q.y - p.y)) / (len * len);
          const off = Math.abs((a.x - p.x) * (q.y - p.y) - (a.y - p.y) * (q.x - p.x)) / len;
          const along = Math.abs(a.ux * (q.x - p.x) + a.uy * (q.y - p.y)) / len;
          return off < 0.5 && along > 0.999 && t * len >= ARROW_L / 2 && (1 - t) * len >= ARROW_L / 2;
        });
        expect(on, `link ${String(l.link)}`).toBe(true);
      }
      const { request: r, reply: p } = l.arrows;
      expect(Math.hypot(r.x - p.x, r.y - p.y), `link ${String(l.link)}`).toBeGreaterThanOrEqual(2 * ARROW_HALF + 3);
    }
  });

  it("keeps the panel's boards apart and inside the canvas, the alarm clear of every station", () => {
    // A tall yard has no phase plate (its text alternative says the phase), and its alarm is a lamp in the top corner.
    const boards = [g.alarm, ...(g.phase === null ? [] : [g.phase]), g.weighbridge, g.key];
    expect(g.phase === null).toBe(g.orientation === "tall");
    for (const b of [...boards, g.alarm]) expect(inside(g, b)).toBe(true);
    for (const [i, a] of boards.entries()) for (const b of boards.slice(i + 1)) expect(overlaps(a, b)).toBe(false);
    for (const p of g.plates) for (const b of [p.box, ...p.signals, p.tag, ...(p.manifest === null ? [] : [p.manifest])]) expect(overlaps(g.alarm, b)).toBe(false);
    // The weighbridge stands under both banks' manifests, each joined to it by a stub.
    const manifests = g.plates.flatMap((p) => (p.manifest === null ? [] : [p.manifest]));
    for (const m of manifests) {
      expect(g.weighbridge.y).toBeGreaterThanOrEqual(m.y + m.h);
      expect(g.weighbridge.x).toBeLessThanOrEqual(m.x);
      expect(g.weighbridge.x + g.weighbridge.w).toBeGreaterThanOrEqual(m.x + m.w);
    }
    expect(g.beam).toHaveLength(manifests.length);
  });

  it("writes no label under 11 px on a phone", () => {
    for (const v of [g.type.font, g.type.route, g.type.name]) expect(v).toBeGreaterThanOrEqual(11);
  });

  it("marks each section's direction with an arrowhead clear of its car places", () => {
    for (const l of g.links) {
      for (const [a, back] of [[l.arrows.request, false], [l.arrows.reply, true]] as const) {
        const b = { x: a.x - 6, y: a.y - 6, w: 12, h: 12 };
        for (const c of l.slots) expect(overlaps(b, c), `link ${String(l.link)}`).toBe(false);
        // A request's arrowhead points from the up station toward the down one, a reply's back.
        const dx = l.downEnd.x - l.upEnd.x;
        const dy = l.downEnd.y - l.upEnd.y;
        expect(Math.sign(a.ux * dx + a.uy * dy)).toBe(back ? -1 : 1);
      }
    }
  });
});

/**
 * Every bank has a place for "committed" for when its tag labels the clamp: a wide yard's just above the plate, ending
 * at the lock in its top right corner; a tall yard's just above the clamp's label. It is inside the canvas and clear of
 * every other box the yard lays out, so it takes no room from them.
 */
function expectCommittedClear(g: YardGeometry, banks: readonly number[]): void {
  const others: Box[] = [
    g.alarm,
    g.key,
    ...(g.phase === null ? [] : [g.phase]),
    g.weighbridge,
    g.junction.box,
    ...g.plates.flatMap((p) => [p.box, ...p.signals, p.tag, ...(p.manifest === null ? [] : [p.manifest]), ...(p.committed === null || banks.includes(p.node) ? [] : [p.committed])]),
    ...g.links.flatMap((l) => [...l.slots, l.note, l.clamp.box]),
  ];
  const words: Box[] = [];
  for (const p of g.plates.filter((x) => banks.includes(x.node))) {
    const c = p.committed;
    if (c === null) throw new Error(`bank ${String(p.node)} has no place for its commit's word`);
    expect(inside(g, c)).toBe(true);
    expect(c.w).toBeGreaterThanOrEqual(textWidth(COMMITTED.length, g.type));
    expect(c.h).toBeGreaterThanOrEqual(g.type.line);
    if (g.orientation === "wide") {
      expect(c.x + c.w).toBeLessThanOrEqual(p.lock.x);
      expect(c.x + c.w).toBeGreaterThan(p.lock.x - 4);
      expect(c.y + c.h).toBeLessThanOrEqual(p.box.y);
    } else {
      expect(c.x).toBe(p.tag.x);
      expect(c.y + c.h).toBeLessThanOrEqual(p.tag.y);
    }
    for (const o of others) expect(overlaps(c, o), `bank ${String(p.node)}: committed over ${JSON.stringify(o)}`).toBe(false);
    words.push(c);
  }
  for (const [i, a] of words.entries()) for (const b of words.slice(i + 1)) expect(overlaps(a, b)).toBe(false);
  for (const p of g.plates.filter((x) => !banks.includes(x.node))) expect(p.committed).toBeNull();
}

describe.each([880, 1200, 1500, 1800])("a wide yard %i px wide, as on a 1920 px screen", (width) => {
  it.each([{ banks: [BANK1, BANK2] }, { banks: [BANK2, BANK1] }, { banks: [BANK1] }])("gives each of banks $banks its commit's word by the lock", ({ banks }) => {
    expectCommittedClear(layoutYard(spec(width, banks)), banks);
  });
});

describe("wrapRole", () => {
  it("breaks a role where its longer line is shortest", () => {
    expect(wrapRole("payer and payee bank")).toEqual(["payer and", "payee bank"]);
    expect(wrapRole("payer bank")).toEqual(["payer", "bank"]);
    expect(wrapRole("bank")).toEqual(["bank"]);
  });
});

describe("textWidth", () => {
  it("advances a fixed width per character", () => {
    expect(textWidth(0)).toBe(0);
    expect(textWidth(18)).toBe(18 * DESK_TYPE.advance);
  });
});

describe("the tall yard", () => {
  it("grows with the stations it stacks", () => {
    expect(layoutYard(spec(338, [BANK1, BANK2])).height).toBeGreaterThan(340);
  });
});
