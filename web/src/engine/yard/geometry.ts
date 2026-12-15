import { NodeID, stateNames } from "../../gen/constants.ts";
import { diagramEdges, diagramNodes } from "../model/stateDiagram.ts";
import type { Box } from "../geometry.ts";

/**
 * Where everything of the yard sits, in CSS pixels: a pure function of the
 * stations a payment involves and the width the yard gets, computed once
 * per payment and size, never per frame. Two orientations: "wide" for a
 * desktop card (the PSP over the switch, the payer bank left of it and the
 * payee bank right), and "tall" for a phone (everything down one spine,
 * the banks side by side under the switch).
 */

export interface Point {
  readonly x: number;
  readonly y: number;
}

export type Orientation = "wide" | "tall";

/** What the yard is laid out for: its stations (by node) and its width. */
export interface YardSpec {
  /** Banks in placing order: the payer bank (left in a wide yard), then the payee bank; one bank for an intra-bank payment. */
  readonly banks: readonly number[];
  /**
   * The station names and roles, for the nameplates' widths, in the order of the payment's stations
   * (PaymentModel.stations): each station after the first hangs off the one before it on the way from the client,
   * and the link to it has its index less one as its id (PaymentModel.links), whichever side a bank is drawn on.
   */
  readonly plates: readonly { readonly node: number; readonly name: string; readonly role: string; readonly signals: number }[];
  readonly width: number;
  /** The most ledger rows a bank's manifest lists in any frame; MANIFEST_ROWS when absent. */
  readonly manifestRows?: number;
}

export interface PlateGeo {
  readonly node: number;
  readonly box: Box;
  /** One per signal, in the order of the station's signals: the lamp at the left, the state's name after it. */
  readonly signals: readonly Box[];
  /** Where the station's status tag goes: down, restarted, tombstone, clock jump. */
  readonly tag: Box;
  /** The bank's manifest board (its ledger rows), null for other stations. */
  readonly manifest: Box | null;
  /** Where the lock that closes on a commit is drawn: the plate's top right corner. */
  readonly lock: Point;
}

export interface LinkGeo {
  /** The id of the payment's link this draws (PaymentModel.links); YardGeometry.links[id] is this link. */
  readonly link: number;
  readonly up: number;
  readonly down: number;
  /** Centre line from the up station to the down station. */
  readonly track: readonly Point[];
  /** The request section (up to down) and the reply section (down to up), either side of the centre line. */
  readonly request: readonly Point[];
  readonly reply: readonly Point[];
  /** Car places along the link, from the up end to the down end. */
  readonly slots: readonly Box[];
  /** The passing loop's car place, where a held car waits while others overtake, and the loop's track; null without room. */
  readonly loop: Box | null;
  readonly loopTrack: readonly Point[];
  /** Where the link's notes go: a deadline's countdown at its guarding signal, a partition. */
  readonly note: Box;
  /** The link's ends: a guarding signal stands at the end of the station whose deadline counts down. */
  readonly upEnd: Point;
  readonly downEnd: Point;
  /** The buffer stop at the down end, where a car a tombstone refuses is turned back. */
  readonly buffer: Point;
  /**
   * The clamp at the buffer stop: its centre, the unit direction of the track into the station, and the box its bar
   * and lock cover, which no car place comes near, so a car on the link never runs over it.
   */
  readonly clamp: { readonly at: Point; readonly ux: number; readonly uy: number; readonly box: Box };
}

export interface JunctionNode {
  readonly state: number;
  readonly box: Box;
  /** The state's name, whole on one line: never broken inside the name. */
  readonly lines: readonly string[];
}

/** The switch's route: one place per switch state and one line per transition (diagramEdges order). */
export interface JunctionGeo {
  readonly box: Box;
  /** The states' type: FONT_PX and ADVANCE_PX where the longest name fits its column, smaller on a phone. */
  readonly fontPx: number;
  readonly advance: number;
  readonly nodes: readonly JunctionNode[];
  readonly edges: readonly { readonly from: Point; readonly to: Point }[];
}

export interface YardGeometry {
  readonly orientation: Orientation;
  readonly width: number;
  readonly height: number;
  /** One per station of the spec, in its order. */
  readonly plates: readonly PlateGeo[];
  /** By link id: links[i].link is i. */
  readonly links: readonly LinkGeo[];
  readonly junction: JunctionGeo;
  /** The panel's alarm, where a violation is named. */
  readonly alarm: Box;
  /** The simulator phase. */
  readonly phase: Box;
  /** The weighbridge: the run's conservation after the event. */
  readonly weighbridge: Box;
  /**
   * A corner kept free for the control that opens the yard's key ("What am I looking at?"), under the phase on a wide
   * yard and at the foot of a tall one: as wide as KEY_W where there is room, narrower on a phone, where the control
   * says less.
   */
  readonly key: Box;
}

/** Monospace metrics of every yard label: 10 px JetBrains Mono advances 6 px per character, lines 12 px apart. */
export const FONT_PX = 10;
export const ADVANCE_PX = 6;
export const LINE_PX = 12;
/** The switch's states on a phone's route, where a whole name at FONT_PX is wider than its column. */
const ROUTE_SMALL_PX = 8;
/**
 * A car holds three lines of at most CAR_CHARS characters, CAR_PAD in from its sides: room for a reply's outcome
 * beside "reordered", with "answering trip N" on the line under them.
 */
export const CAR_CHARS = 19;
export const CAR_PAD = 3;
export const CAR_LINES = 3;
const PAD = 6;
export const CAR_W = CAR_CHARS * ADVANCE_PX + 2 * CAR_PAD;
export const CAR_H = CAR_LINES * LINE_PX + 4;
const GAP = 6;
/**
 * The least room between two car places, the passing loop's included: the ring around a selected car and the
 * outline of the car that broke an invariant stand outside the car's box, and the two never touch.
 */
export const CAR_CLEARANCE = GAP;
/** How far a bank section's passing loop stands below its track's car places. */
const LOOP_DROP = 2 * CAR_CLEARANCE;
const M = 8;
const PLATE_H = 32;
const SIGNAL_H = 14;
/** A signal: its lamp, then a state name of up to SIGNAL_CHARS. */
const LAMP_W = 14;
const SIGNAL_CHARS = 16;
const SIGNAL_W = LAMP_W + SIGNAL_CHARS * ADVANCE_PX;
/** Notes and tags: up to NOTE_CHARS a line. */
const NOTE_CHARS = 22;
const NOTE_LINES = 2;
const NOTE_W = NOTE_CHARS * ADVANCE_PX + 2 * PAD;
const NOTE_H = NOTE_LINES * LINE_PX + 4;
const TAG_H = SIGNAL_H;
/** A bank's column: nameplate, signals, tag, and the manifest of up to MANIFEST_ROWS accounts under a heading. */
const BANK_W = 144;
export const MANIFEST_ROWS = 5;
const TRACK_OFFSET = 5;
/**
 * The clamp at a buffer stop: half its bar's length across the sections, how far inside the link's end its bar
 * stands, and the side of the lock square at the bar's end. It stands just short of the station, clear of the car
 * place nearest it and of the arrowhead a car shows beyond its leading edge.
 */
export const CLAMP_HALF = 10;
const CLAMP_IN = 2;
export const CLAMP_LOCK = 6;
const ALARM_W = 272;
const ALARM_H = 2 * LINE_PX + 8;
const PHASE_W = 136;
const WEIGH_W = 228;
const WEIGH_H = 2 * LINE_PX + 4;
/** The room the key's control takes at most: a small button with its words, and its height. */
export const KEY_W = 184;
const KEY_H = 28;
/** At most this many car places on a link. */
const MAX_SLOTS = 3;
/** A wide yard needs this much width; narrower, the yard is tall. */
export const WIDE_MIN = 880;
const WIDE_HEIGHT = 340;
const ROUTE_ROW_WIDE = 30;
const ROUTE_ROW_TALL = 30;
/** The gap between a note and the plate it stands beside. */
const NOTE_GAP = 2;

/** A manifest's height: a heading and up to `rows` ledger rows. */
function manifestH(rows: number): number {
  return (Math.min(rows, MANIFEST_ROWS) + 1) * LINE_PX + 8;
}

/** The width of a text of n characters in the yard's face. */
export function textWidth(n: number): number {
  return n * ADVANCE_PX;
}

export function layoutYard(spec: YardSpec): YardGeometry {
  return spec.width >= WIDE_MIN ? wide(spec) : tall(spec);
}

function box(x: number, y: number, w: number, h: number): Box {
  return { x, y, w, h };
}

function plateWidth(spec: YardSpec, node: number): number {
  const p = spec.plates.find((q) => q.node === node);
  return Math.max(56, textWidth(Math.max(p?.name.length ?? 0, p?.role.length ?? 0)) + 2 * PAD);
}

/** The id of the link down to a station: its place in the spec's stations, less one (YardSpec.plates). */
function linkTo(spec: YardSpec, node: number): number {
  return spec.plates.findIndex((q) => q.node === node) - 1;
}

/** The plates in the spec's order of stations, whichever side each bank is drawn on. */
function inOrder(spec: YardSpec, plates: PlateGeo[]): PlateGeo[] {
  const at = (node: number) => spec.plates.findIndex((q) => q.node === node);
  return plates.sort((a, b) => at(a.node) - at(b.node));
}

/** The links in id order, so that a car's link id indexes them. */
function byId(links: LinkGeo[]): LinkGeo[] {
  return links.sort((a, b) => a.link - b.link);
}

function signalCount(spec: YardSpec, node: number): number {
  return spec.plates.find((q) => q.node === node)?.signals ?? 0;
}

/** Car places in a straight run from a to b (horizontal or vertical), centred in it, at most MAX_SLOTS. */
function slotsAlong(a: Point, b: Point): Box[] {
  const horizontal = a.y === b.y;
  const len = horizontal ? Math.abs(b.x - a.x) : Math.abs(b.y - a.y);
  const size = horizontal ? CAR_W : CAR_H;
  const n = Math.max(1, Math.min(MAX_SLOTS, Math.floor((len - 2 * GAP + GAP) / (size + GAP))));
  const used = n * size + (n - 1) * GAP;
  const dir = horizontal ? Math.sign(b.x - a.x) || 1 : Math.sign(b.y - a.y) || 1;
  const start = (horizontal ? a.x : a.y) + (dir * (len - used)) / 2;
  const out: Box[] = [];
  for (let i = 0; i < n; i++) {
    const lead = start + dir * i * (size + GAP);
    const first = dir > 0 ? lead : lead - size;
    out.push(horizontal ? box(first, a.y - CAR_H / 2, CAR_W, CAR_H) : box(a.x - CAR_W / 2, first, CAR_W, CAR_H));
  }
  return out;
}

/** A polyline moved sideways by d (positive: to the left of the direction of travel, in screen axes). */
function offset(points: readonly Point[], d: number): Point[] {
  const out: Point[] = [];
  const at = (i: number): Point => points[Math.max(0, Math.min(points.length - 1, i))] ?? { x: 0, y: 0 };
  for (let i = 0; i < points.length; i++) {
    const p = at(i);
    const q = at(i + 1);
    const r = at(i - 1);
    const dx = (i + 1 < points.length ? q.x - p.x : p.x - r.x) || 0;
    const dy = (i + 1 < points.length ? q.y - p.y : p.y - r.y) || 0;
    const len = Math.hypot(dx, dy) || 1;
    out.push({ x: p.x + (dy / len) * d, y: p.y - (dx / len) * d });
  }
  return out;
}

interface LinkParts {
  readonly link: number;
  readonly up: number;
  readonly down: number;
  readonly track: readonly Point[];
  /** The straight run the car places sit on. */
  readonly run: readonly [Point, Point];
  /** Car places of their own instead of places along the run. */
  readonly slots?: readonly Box[];
  readonly loop: Box | null;
  readonly note: Box;
}

function linkGeo(p: LinkParts): LinkGeo {
  const slots = p.slots ?? slotsAlong(p.run[0], p.run[1]);
  const loop = p.loop;
  const [a, b] = p.run;
  const horizontal = a.y === b.y;
  let loopTrack: Point[] = [];
  if (loop !== null) {
    const cx = loop.x + loop.w / 2;
    const cy = loop.y + loop.h / 2;
    loopTrack = horizontal
      ? [{ x: loop.x - GAP, y: a.y }, { x: loop.x, y: cy }, { x: loop.x + loop.w, y: cy }, { x: loop.x + loop.w + GAP, y: a.y }]
      : [{ x: a.x, y: loop.y - GAP }, { x: cx, y: loop.y }, { x: cx, y: loop.y + loop.h }, { x: a.x, y: loop.y + loop.h + GAP }];
  }
  const first = p.track[0] ?? a;
  const last = p.track.at(-1) ?? b;
  const prev = p.track.at(-2) ?? first;
  const len = Math.hypot(last.x - prev.x, last.y - prev.y) || 1;
  const ux = (last.x - prev.x) / len;
  const uy = (last.y - prev.y) / len;
  const at = { x: last.x - ux * CLAMP_IN, y: last.y - uy * CLAMP_IN };
  const ends = [
    { x: at.x + uy * CLAMP_HALF, y: at.y - ux * CLAMP_HALF },
    { x: at.x - uy * CLAMP_HALF, y: at.y + ux * CLAMP_HALF },
  ];
  const lo = { x: Math.min(...ends.map((e) => e.x)) - CLAMP_LOCK / 2, y: Math.min(...ends.map((e) => e.y)) - CLAMP_LOCK / 2 };
  const hi = { x: Math.max(...ends.map((e) => e.x)) + CLAMP_LOCK / 2, y: Math.max(...ends.map((e) => e.y)) + CLAMP_LOCK / 2 };
  return {
    link: p.link,
    up: p.up,
    down: p.down,
    track: p.track,
    request: offset(p.track, TRACK_OFFSET),
    reply: offset(p.track, -TRACK_OFFSET),
    slots,
    loop,
    loopTrack,
    note: p.note,
    upEnd: first,
    downEnd: last,
    buffer: last,
    clamp: { at, ux, uy, box: box(lo.x, lo.y, hi.x - lo.x, hi.y - lo.y) },
  };
}

/** Two car places side by side at height y, either side of a vertical track at x: a compact link one car long. */
function slotsAcross(x: number, y: number): Box[] {
  return [box(x - GAP / 2 - CAR_W, y, CAR_W, CAR_H), box(x + GAP / 2, y, CAR_W, CAR_H)];
}

/** A station's column of signals and tag under a box, and its manifest under them when it is a bank. */
function plateGeo(node: number, plate: Box, signals: number, x: number, w: number, top: number, rows: number): PlateGeo {
  const boxes: Box[] = [];
  for (let i = 0; i < signals; i++) boxes.push(box(x, top + i * (SIGNAL_H + 2), Math.min(w, SIGNAL_W), SIGNAL_H));
  const tagY = top + signals * (SIGNAL_H + 2);
  return {
    node,
    box: plate,
    signals: boxes,
    tag: box(x, tagY, w, TAG_H),
    manifest: node >= NodeID.FirstBank ? box(x, tagY + TAG_H + 4, w, manifestH(rows)) : null,
    lock: { x: plate.x + plate.w, y: plate.y },
  };
}

/** A station whose signals sit to the right of its plate, and its tag under them. */
function sidePlate(node: number, plate: Box, signals: number): PlateGeo {
  const x = plate.x + plate.w + GAP;
  const boxes: Box[] = [];
  for (let i = 0; i < signals; i++) boxes.push(box(x, plate.y + i * (SIGNAL_H + 2), SIGNAL_W, SIGNAL_H));
  return { node, box: plate, signals: boxes, tag: box(x, plate.y + signals * (SIGNAL_H + 2), SIGNAL_W, TAG_H), manifest: null, lock: { x: plate.x + plate.w, y: plate.y } };
}

function junction(cx: number, top: number, colW: number, rowH: number): JunctionGeo {
  const cols = 1 + Math.max(...diagramNodes.map((n) => n.col));
  const rows = 1 + Math.max(...diagramNodes.map((n) => n.row));
  const left = cx - (cols * colW) / 2;
  const longest = Math.max(...diagramNodes.map((n) => (stateNames[n.state] ?? "").length));
  // A narrow column takes the smaller type rather than breaking a state's name.
  const small = textWidth(longest) + PAD + GAP > colW;
  const fontPx = small ? ROUTE_SMALL_PX : FONT_PX;
  const advance = (fontPx * ADVANCE_PX) / FONT_PX;
  const nodes = diagramNodes.map((n) => {
    const lines = [stateNames[n.state] ?? ""];
    const w = Math.ceil(advance * Math.max(...lines.map((l) => l.length))) + PAD;
    const h = lines.length * LINE_PX + 2;
    const x = left + n.col * colW + colW / 2;
    const y = top + n.row * rowH + rowH / 2;
    return { state: n.state, box: box(x - w / 2, y - h / 2, w, h), lines };
  });
  const centre = (state: number): Point => {
    const b = nodes.find((n) => n.state === state)?.box ?? box(cx, top, 0, 0);
    return { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  };
  return {
    box: box(left, top, cols * colW, rows * rowH),
    fontPx,
    advance,
    nodes,
    edges: diagramEdges.map((e) => ({ from: centre(e.from), to: centre(e.to) })),
  };
}

function wide(spec: YardSpec): YardGeometry {
  const W = spec.width;
  const cx = Math.round(W / 2);
  const clientW = plateWidth(spec, NodeID.NodeClient);
  const pspW = plateWidth(spec, NodeID.NodePSP);
  const switchW = plateWidth(spec, NodeID.NodeSwitch);
  const client = box(M, 12, clientW, PLATE_H);
  const psp = box(cx - pspW / 2, 12, pspW, PLATE_H);
  const sw = box(cx - switchW / 2, 150, switchW, PLATE_H);
  const top = 28;
  const links: LinkGeo[] = [];
  links.push(
    linkGeo({
      link: 0,
      up: NodeID.NodeClient,
      down: NodeID.NodePSP,
      track: [{ x: client.x + client.w, y: top }, { x: psp.x, y: top }],
      run: [{ x: client.x + client.w, y: top }, { x: psp.x, y: top }],
      loop: box(client.x + client.w + GAP, 56, CAR_W, CAR_H),
      note: box(Math.min(psp.x, cx - CAR_W / 2) - GAP - NOTE_W, 56, NOTE_W, NOTE_H),
    }),
  );
  links.push(
    linkGeo({
      link: 1,
      up: NodeID.NodePSP,
      down: NodeID.NodeSwitch,
      track: [{ x: cx, y: psp.y + PLATE_H }, { x: cx, y: sw.y }],
      run: [{ x: cx, y: psp.y + PLATE_H + 2 }, { x: cx, y: sw.y - 6 }],
      loop: box(cx + CAR_W / 2 + 2 * GAP, 52, CAR_W, CAR_H),
      note: box(cx - CAR_W / 2 - GAP - NOTE_W, 98, NOTE_W, NOTE_H),
    }),
  );
  const mid = sw.y + PLATE_H / 2;
  const plates: PlateGeo[] = [
    { ...sidePlate(NodeID.NodeClient, client, 0), tag: box(client.x, client.y + PLATE_H + 4, SIGNAL_W, TAG_H) },
    sidePlate(NodeID.NodePSP, psp, signalCount(spec, NodeID.NodePSP)),
    { node: NodeID.NodeSwitch, box: sw, signals: [], tag: box(cx - SIGNAL_W / 2, sw.y + PLATE_H + 4, SIGNAL_W, TAG_H), manifest: null, lock: { x: sw.x + sw.w, y: sw.y } },
  ];
  const sides = spec.banks.length === 1 ? [1] : [-1, 1];
  spec.banks.slice(0, 2).forEach((node, i) => {
    const side = sides[i] ?? 1;
    const colX = side < 0 ? M : W - M - BANK_W;
    const plate = box(colX, sw.y, BANK_W, PLATE_H);
    plates.push(plateGeo(node, plate, signalCount(spec, node), colX, BANK_W, sw.y + PLATE_H + 4, spec.manifestRows ?? MANIFEST_ROWS));
    const inner = side < 0 ? sw.x : sw.x + sw.w;
    const outer = side < 0 ? colX + BANK_W : colX;
    const loop = box(side < 0 ? outer + GAP : outer - GAP - CAR_W, mid + CAR_H / 2 + LOOP_DROP, CAR_W, CAR_H);
    // The note sits under the switch's tag, beside the loop, as near the guarding signal as the loop lets it.
    const noteY = mid + CAR_H / 2 + 4 + TAG_H + 2;
    const noteX = side < 0 ? Math.max(inner - GAP - NOTE_W, loop.x + loop.w + GAP) : Math.min(inner + GAP, loop.x - GAP - NOTE_W);
    links.push(
      linkGeo({
        link: linkTo(spec, node),
        up: NodeID.NodeSwitch,
        down: node,
        track: [{ x: inner, y: mid }, { x: outer, y: mid }],
        run: [{ x: inner - side * GAP, y: mid }, { x: outer + side * GAP, y: mid }],
        loop,
        note: box(noteX, noteY, NOTE_W, NOTE_H),
      }),
    );
  });
  return {
    orientation: "wide",
    width: W,
    height: WIDE_HEIGHT,
    plates: inOrder(spec, plates),
    links: byId(links),
    junction: junction(cx, 236, textWidth(SIGNAL_CHARS) + 12, ROUTE_ROW_WIDE),
    alarm: box(W - M - ALARM_W, M, ALARM_W, ALARM_H),
    phase: box(W - M - PHASE_W, M + ALARM_H + 4, PHASE_W, LINE_PX + 2),
    weighbridge: box(M, 100, WEIGH_W, WEIGH_H),
    // Under the phase, in the corner the alarm heads: the bank's manifest below it grows with the payment's accounts.
    key: box(W - M - KEY_W, M + ALARM_H + 4 + LINE_PX + 2 + GAP, KEY_W, KEY_H),
  };
}

/** The key's corner at the foot of a tall yard: right of the route's states in its last row, as wide as they leave. */
function keyCorner(W: number, bottom: number, route: JunctionGeo): Box {
  const y = bottom - KEY_H;
  const beside = route.nodes.filter((n) => n.box.y + n.box.h > y).map((n) => n.box.x + n.box.w);
  const from = Math.max(M, ...beside) + GAP;
  const w = Math.min(KEY_W, W - M - from);
  return box(W - M - w, y, w, KEY_H);
}

/**
 * The compact yard for a phone or a tablet: one spine from the client
 * through the PSP to the switch, each spine link one car long with its two
 * car places either side of the track and its note beside the plate it
 * leaves; the banks side by side under the switch, their notes beside the
 * switch; the switch's route at the foot, the weighbridge in its empty
 * corner.
 */
function tall(spec: YardSpec): YardGeometry {
  const W = spec.width;
  const cx = Math.round(W / 2);
  const half = Math.floor((W - 2 * M - GAP) / 2);
  const alarm = box(W - M - half, M, half, ALARM_H);
  const phase = box(M, M, Math.min(PHASE_W, half), LINE_PX + 2);
  const plates: PlateGeo[] = [];
  const links: LinkGeo[] = [];
  /** A note left of a plate, as wide as the room there. */
  const beside = (plate: Box): Box => box(M, plate.y + (PLATE_H - NOTE_H) / 2, Math.min(NOTE_W, plate.x - NOTE_GAP - M), NOTE_H);
  /** A vertical link down the spine from the plate above to the next plate, one car long. */
  const spine = (link: number, up: number, down: number, above: Box): Box => {
    const run0 = above.y + PLATE_H + GAP;
    const pw = plateWidth(spec, down);
    const next = box(cx - pw / 2, run0 + CAR_H + GAP, pw, PLATE_H);
    links.push(
      linkGeo({
        link,
        up,
        down,
        track: [{ x: cx, y: above.y + PLATE_H }, { x: cx, y: next.y }],
        run: [{ x: cx, y: run0 }, { x: cx, y: run0 + CAR_H }],
        slots: slotsAcross(cx, run0),
        loop: null,
        note: beside(above),
      }),
    );
    return next;
  };
  const clientW = plateWidth(spec, NodeID.NodeClient);
  const client = box(cx - clientW / 2, alarm.y + ALARM_H + GAP, clientW, PLATE_H);
  const psp = spine(0, NodeID.NodeClient, NodeID.NodePSP, client);
  const sw = spine(1, NodeID.NodePSP, NodeID.NodeSwitch, psp);
  plates.push(sidePlate(NodeID.NodeClient, client, 0));
  plates.push(sidePlate(NodeID.NodePSP, psp, signalCount(spec, NodeID.NodePSP)));
  // The switch's tag sits under its plate, between the tracks that leave its corners for the banks.
  const swTag = box(sw.x, sw.y + PLATE_H + 2, Math.min(SIGNAL_W, W - M - sw.x), TAG_H);
  plates.push({ node: NodeID.NodeSwitch, box: sw, signals: [], tag: swTag, manifest: null, lock: { x: sw.x + sw.w, y: sw.y } });
  const colW = (W - 2 * M - GAP) / 2;
  const runTop = swTag.y + TAG_H + 8;
  const runBottom = runTop + 2 * CAR_H + 3 * GAP;
  const rows = spec.manifestRows ?? MANIFEST_ROWS;
  const banks = spec.banks.slice(0, 2);
  const sides = banks.length === 1 ? [1] : [0, 1];
  let below = runBottom;
  banks.forEach((node, i) => {
    const col = sides[i] ?? 1;
    const colX = M + col * (colW + GAP);
    const x = colX + colW / 2;
    const plate = box(colX, runBottom + GAP, colW, PLATE_H);
    const pg = plateGeo(node, plate, signalCount(spec, node), colX, colW, plate.y + PLATE_H + 4, rows);
    plates.push(pg);
    below = Math.max(below, (pg.manifest?.y ?? 0) + manifestH(rows));
    // Each bank's note stands beside the switch, on the bank's side.
    const right = sw.x + sw.w + NOTE_GAP;
    const note = col === 0 ? beside(sw) : box(right, sw.y + (PLATE_H - NOTE_H) / 2, Math.min(NOTE_W, W - M - right), NOTE_H);
    const corner = col === 0 ? sw.x : sw.x + sw.w;
    links.push(
      linkGeo({
        link: linkTo(spec, node),
        up: NodeID.NodeSwitch,
        down: node,
        track: [{ x: corner, y: sw.y + PLATE_H }, { x, y: runTop - 8 }, { x, y: plate.y }],
        run: [{ x, y: runTop }, { x, y: runBottom }],
        loop: null,
        note,
      }),
    );
  });
  const colWidth = (W - 2 * M) / (1 + Math.max(...diagramNodes.map((n) => n.col)));
  const route = junction(cx, below + 8, colWidth, ROUTE_ROW_TALL);
  const key = keyCorner(W, route.box.y + route.box.h, route);
  // The route's first row holds only its last states, on the right: the weighbridge takes the corner on the left.
  const weighbridge = box(M, route.box.y + 2, Math.min(WEIGH_W, 2 * colWidth - GAP), WEIGH_H);
  return {
    orientation: "tall",
    width: W,
    height: route.box.y + route.box.h + M,
    plates: inOrder(spec, plates),
    links: byId(links),
    junction: route,
    alarm,
    phase,
    weighbridge,
    key,
  };
}
