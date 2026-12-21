import { NodeID, stateNames, SwitchState } from "../../gen/constants.ts";
import { diagramEdges } from "../model/stateDiagram.ts";
import type { Box } from "../geometry.ts";

/**
 * Where everything of the yard sits, in CSS pixels: a pure function of the
 * stations a payment involves and the width the yard gets, computed once
 * per payment and size, never per frame. Two orientations: "wide" for a
 * desktop card (the PSP over the switch, the payer bank left of it and the
 * payee bank right, the switch's points under the switch), and "tall" for
 * a phone or a tablet (everything down one spine, the banks side by side
 * under the switch, the points at the foot).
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

/**
 * The yard's type, in CSS pixels: the size of its labels and of the station names on the nameplates, each with the
 * advance of a character of the monospace face (0.6 of the size) and the distance between lines.
 */
export interface YardType {
  readonly font: number;
  readonly advance: number;
  readonly line: number;
  readonly name: number;
  readonly nameAdvance: number;
  readonly nameLine: number;
  /** The switch's state names on its points. */
  readonly route: number;
  readonly routeAdvance: number;
}

/** From a tablet up: no label under 12 px, station names 14 px. */
export const DESK_TYPE: YardType = { font: 12, advance: 7.2, line: 15, name: 14, nameAdvance: 8.4, nameLine: 18, route: 12, routeAdvance: 7.2 };
/** A phone: the yard fits a first screen above the step list. */
export const PHONE_TYPE: YardType = { font: 10, advance: 6, line: 11, name: 12, nameAdvance: 7.2, nameLine: 14, route: 8, routeAdvance: 4.8 };
/** From this width the desk type is used. */
const DESK_TYPE_MIN = 600;

/** A car's place: its size; a line of it holds CAR_CHARS characters. */
export interface CarSize {
  readonly w: number;
  readonly h: number;
}

export interface PlateGeo {
  readonly node: number;
  readonly box: Box;
  /** One per signal, in the order of the station's signals: the signal head at the left, the state's name after it. */
  readonly signals: readonly Box[];
  /** Where the station's status tag goes: down, restarted, tombstone, clock jump. */
  readonly tag: Box;
  /** The bank's manifest plate (its ledger rows), null for other stations. */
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
  /** The request section (up to down) and the reply section (down to up), either side of the centre line, short of the plates at both ends. */
  readonly request: readonly Point[];
  readonly reply: readonly Point[];
  /** Car places along the link, from the up end to the down end. */
  readonly slots: readonly Box[];
  /** The deadline plate of the link: its countdown, with the deadline's signal head at its left. */
  readonly note: Box;
  /** The link's ends. */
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
  /** Where the state stands on the track. */
  readonly at: Point;
  /** The state's signal head and its name after it. */
  readonly box: Box;
  /** The state's name, whole on one line. */
  readonly lines: readonly string[];
}

/** One transition as track: from one state's place to the next, leaving on the diagonal and running straight in. */
export interface JunctionEdge {
  readonly path: readonly Point[];
  readonly length: number;
}

/** Points where the switch's route can leave a state more than one way: the blade lies on one exit at a time. */
export interface JunctionPoints {
  readonly state: number;
  readonly at: Point;
  /** The exits, as indices into the junction's edges (diagramEdges order); the first is the normal one. */
  readonly exits: readonly number[];
}

/** The switch's points: one place per switch state and one track per transition (diagramEdges order). */
export interface JunctionGeo {
  /** The instrument plate the points are drawn on; the names are in the yard type's route size. */
  readonly box: Box;
  readonly nodes: readonly JunctionNode[];
  readonly edges: readonly JunctionEdge[];
  readonly points: readonly JunctionPoints[];
  /** The bracket from the switch's nameplate to the plate of its points. */
  readonly lead: readonly [Point, Point];
}

export interface YardGeometry {
  readonly orientation: Orientation;
  readonly width: number;
  readonly height: number;
  readonly type: YardType;
  readonly car: CarSize;
  /** One per station of the spec, in its order. */
  readonly plates: readonly PlateGeo[];
  /** By link id: links[i].link is i. */
  readonly links: readonly LinkGeo[];
  readonly junction: JunctionGeo;
  /** The panel's alarm plate, where a violation is named beside its lamp. */
  readonly alarm: Box;
  /** The simulator phase. */
  readonly phase: Box;
  /** The weighbridge: the run's conservation after the event, on the beam that joins the banks' manifests. */
  readonly weighbridge: Box;
  /** The beam from each manifest to the weighbridge, as polylines. */
  readonly beam: readonly (readonly Point[])[];
  /**
   * A corner kept free for the control that opens the yard's key ("What am I looking at?"): as wide as KEY_W where
   * there is room, narrower on a phone, where the control says less.
   */
  readonly key: Box;
}

/** A car holds three lines of at most CAR_CHARS characters, CAR_PAD in from its sides. */
export const CAR_CHARS = 19;
export const CAR_PAD = 3;
export const CAR_LINES = 3;
const GAP = 6;
/**
 * The least room between two car places: the ring around a selected car and the outline of the car that broke an
 * invariant stand outside the car's box, and the two never touch.
 */
export const CAR_CLEARANCE = GAP;
/** Inside a plate: from its edge to its text. */
export const PLATE_PAD = 7;
/** A signal head: its housing's width, and the room from its left to the state's name. */
export const HEAD_W = 12;
export const HEAD_H = 18;
export const HEAD_ROOM = HEAD_W + 6;
const SIGNAL_CHARS = 16;
/** A deadline plate: its signal head, then up to 22 characters a line, two lines. */
const NOTE_CHARS = 25;
/** A manifest: "receivable -105,312.23" and room to spare. */
const MANIFEST_CHARS = 22;
export const MANIFEST_ROWS = 5;
const WEIGH_CHARS = 23;
const PHASE_CHARS = 18;
/** The centre lines of a link's two sections stand this far either side of the link's centre line. */
export const TRACK_OFFSET = 5;
/** A section stops this far short of the plates at its ends: its ends show. */
export const SECTION_GAP = 4;
/**
 * The clamp at a buffer stop: half its bar's length across the sections, how far inside the link's end its bar
 * stands, and the side of the lock square beside the bar.
 */
export const CLAMP_HALF = 13;
const CLAMP_IN = 7;
export const CLAMP_LOCK = 10;
/** The room the clamp takes at a bank's end of its link, clear of the nearest car place and of its arrowhead. */
const CLAMP_ROOM = CLAMP_IN + CLAMP_LOCK / 2 + 6;
/** The room the key's control takes at most: a small button with its words, and its height. */
export const KEY_W = 184;
const KEY_H = 28;
/** At most this many car places on a link. */
const MAX_SLOTS = 2;
/** A wide yard needs this much width; narrower, the yard is tall. */
export const WIDE_MIN = 880;
/** The switch's tag in a wide yard: "clock +1.234 s" and room to spare. */
const SWITCH_TAG_W = 120;
/** The gap between two cars across a vertical link: the link's two sections run between them. */
const ACROSS = 24;
/** The length of a blade at a set of points. */
export const BLADE = 14;
/** The rows of the points, apart, and a state's name above or below its row, this far from the track's centre. */
const ROW_GAP = 22;
const LABEL_OFF = 5;

/** A box of up to `chars` characters a line and `lines` lines of the label type, with a plate's padding. */
function plateBox(t: YardType, chars: number, lines: number): { w: number; h: number } {
  return { w: Math.ceil(chars * t.advance) + 2 * PLATE_PAD, h: lines * t.line + 8 };
}

/** The width of a text of n characters in the yard's label type. */
export function textWidth(n: number, t: YardType = DESK_TYPE): number {
  return n * t.advance;
}

export function typeFor(width: number): YardType {
  return width >= DESK_TYPE_MIN ? DESK_TYPE : PHONE_TYPE;
}

export function carSize(t: YardType): CarSize {
  return { w: Math.ceil(CAR_CHARS * t.advance) + 2 * CAR_PAD, h: CAR_LINES * t.line + 6 };
}

export function layoutYard(spec: YardSpec): YardGeometry {
  return spec.width >= WIDE_MIN ? wide(spec) : tall(spec);
}

function box(x: number, y: number, w: number, h: number): Box {
  return { x, y, w, h };
}

function plateHeight(t: YardType): number {
  return t.nameLine + t.line + 6;
}

function plateWidth(spec: YardSpec, node: number, t: YardType): number {
  const p = spec.plates.find((q) => q.node === node);
  return Math.ceil(Math.max(50, (p?.name.length ?? 0) * t.nameAdvance, (p?.role.length ?? 0) * t.advance)) + 2 * PLATE_PAD;
}

/** A station's signal: its head and a state's name of SIGNAL_CHARS, as tall as the head. */
function signalW(t: YardType): number {
  return Math.ceil(HEAD_ROOM + SIGNAL_CHARS * t.advance);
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

/** Car places in a straight horizontal run from a to b, centred in it, at most MAX_SLOTS. */
function slotsAlong(a: Point, b: Point, car: CarSize): Box[] {
  const len = Math.abs(b.x - a.x);
  const n = Math.max(1, Math.min(MAX_SLOTS, Math.floor((len + GAP) / (car.w + GAP))));
  const used = n * car.w + (n - 1) * GAP;
  const dir = Math.sign(b.x - a.x) || 1;
  const start = a.x + (dir * (len - used)) / 2;
  const out: Box[] = [];
  for (let i = 0; i < n; i++) {
    const lead = start + dir * i * (car.w + GAP);
    out.push(box(dir > 0 ? lead : lead - car.w, a.y - car.h / 2, car.w, car.h));
  }
  return out;
}

/** Two car places side by side at height y, either side of a vertical track at x: a link one car long. */
function slotsAcross(x: number, y: number, car: CarSize): Box[] {
  return [box(x - ACROSS / 2 - car.w, y, car.w, car.h), box(x + ACROSS / 2, y, car.w, car.h)];
}

/**
 * A polyline moved sideways by d (positive: to the left of the direction of travel, in screen axes), with SECTION_GAP
 * cut from both ends, so a section's ends show against the plates.
 */
function offset(points: readonly Point[], d: number): Point[] {
  const out: Point[] = [];
  const at = (i: number): Point => points[Math.max(0, Math.min(points.length - 1, i))] ?? { x: 0, y: 0 };
  const last = points.length - 1;
  for (let i = 0; i <= last; i++) {
    const p = at(i);
    const q = at(i + 1);
    const r = at(i - 1);
    const dx = (i < last ? q.x - p.x : p.x - r.x) || 0;
    const dy = (i < last ? q.y - p.y : p.y - r.y) || 0;
    const len = Math.hypot(dx, dy) || 1;
    const cut = i === 0 ? SECTION_GAP : i === last ? -SECTION_GAP : 0;
    out.push({ x: p.x + (dy * d + dx * cut) / len, y: p.y + (dy * cut - dx * d) / len });
  }
  return out;
}

interface LinkParts {
  readonly link: number;
  readonly up: number;
  readonly down: number;
  readonly track: readonly Point[];
  readonly slots: readonly Box[];
  readonly note: Box;
}

function linkGeo(p: LinkParts): LinkGeo {
  const first = p.track[0] ?? { x: 0, y: 0 };
  const last = p.track.at(-1) ?? first;
  const prev = p.track.at(-2) ?? first;
  const len = Math.hypot(last.x - prev.x, last.y - prev.y) || 1;
  const ux = (last.x - prev.x) / len;
  const uy = (last.y - prev.y) / len;
  const at = { x: last.x - ux * CLAMP_IN, y: last.y - uy * CLAMP_IN };
  // The bar across the sections and the lock past its end, CLAMP_LOCK / 2 round: two corners, `a` along the track
  // and `c` across it (a link ends straight along an axis).
  const r = CLAMP_LOCK / 2;
  const corner = (a: number, c: number): Point => ({ x: at.x + ux * a + uy * c, y: at.y + uy * a - ux * c });
  const lo = corner(-r, -CLAMP_HALF - r);
  const hi = corner(r, CLAMP_HALF + CLAMP_LOCK + r);
  return {
    link: p.link,
    up: p.up,
    down: p.down,
    track: p.track,
    request: offset(p.track, TRACK_OFFSET),
    reply: offset(p.track, -TRACK_OFFSET),
    slots: p.slots,
    note: p.note,
    upEnd: first,
    downEnd: last,
    buffer: last,
    clamp: { at, ux, uy, box: box(Math.min(lo.x, hi.x), Math.min(lo.y, hi.y), Math.abs(hi.x - lo.x), Math.abs(hi.y - lo.y)) },
  };
}

/** A station's column of signals and tag from `top`, and its manifest under them when it is a bank. */
function plateGeo(node: number, plate: Box, signals: number, x: number, w: number, top: number, rows: number, t: YardType): PlateGeo {
  const sh = HEAD_H;
  const boxes: Box[] = [];
  for (let i = 0; i < signals; i++) boxes.push(box(x, top + i * (sh + 2), Math.min(w, signalW(t)), sh));
  const tagY = top + signals * (sh + 2);
  const m = plateBox(t, MANIFEST_CHARS, Math.min(rows, MANIFEST_ROWS) + 1);
  return {
    node,
    box: plate,
    signals: boxes,
    tag: box(x, tagY, w, t.line + 1),
    manifest: node >= NodeID.FirstBank ? box(x, tagY + t.line + 5, Math.max(w, m.w), m.h) : null,
    lock: { x: plate.x + plate.w, y: plate.y },
  };
}

/** A station whose signals sit to the right of its plate, and its tag under them. */
function sidePlate(node: number, plate: Box, signals: number, t: YardType): PlateGeo {
  return plateGeo(node, plate, signals, plate.x + plate.w + GAP, signalW(t), plate.y, 0, t);
}

/** Where a state's name stands: above or below its place on the track, or after it on the track's own line. */
type Side = "above" | "below" | "right";

interface Place {
  readonly state: number;
  readonly x: number;
  /** 0 the main line, 1 the siding of CREDIT_UNCERTAIN and FAILED, 2 the siding to REVERSED. */
  readonly row: number;
  readonly side: Side;
}

/** The width of a state's signal head and name. */
function routeLabelW(state: number, t: YardType): number {
  return Math.ceil(HEAD_ROOM + (stateNames[state] ?? "").length * t.routeAdvance);
}

/**
 * Where each state stands on the points, from the left of the track: the main line INITIATED, DEBIT_RESERVED,
 * CREDIT_POSTED, COMPLETED; FAILED on a siding off INITIATED; CREDIT_UNCERTAIN on a loop from DEBIT_RESERVED back to
 * CREDIT_POSTED; REVERSAL_PENDING and REVERSED on the siding under them. Each state is placed as far left as the names
 * before it allow. `compact` (a phone) sets CREDIT_POSTED's name under the main line and COMPLETED's and REVERSED's
 * above theirs, so the points fit a narrow screen.
 */
function places(t: YardType, compact: boolean): Place[] {
  const S = SwitchState;
  const w = (state: number) => routeLabelW(state, t);
  const after = (x: number, state: number) => x + 8 + w(state);
  const init = 0;
  const fail = init + ROW_GAP + 14;
  const reserved = Math.max(after(init, S.SwitchInitiated) - 2, after(fail, S.SwitchFailed) + 6);
  const uncertain = reserved + ROW_GAP + 14;
  const posted = compact ? uncertain + ROW_GAP + 18 : Math.max(after(reserved, S.SwitchDebitReserved) + 4, uncertain + ROW_GAP + 20);
  const completed = compact ? Math.max(after(reserved, S.SwitchDebitReserved) - 2, posted + 10) : after(posted, S.SwitchCreditPosted) + 4;
  const reversed = compact ? Math.max(completed, after(uncertain, S.SwitchCreditUncertain) - 2) : Math.max(completed, after(uncertain, S.SwitchReversalPending) + 2);
  return [
    { state: S.SwitchInitiated, x: init, row: 0, side: "above" },
    { state: S.SwitchDebitReserved, x: reserved, row: 0, side: "above" },
    { state: S.SwitchCreditUncertain, x: uncertain, row: 1, side: compact ? "below" : "right" },
    { state: S.SwitchCreditPosted, x: posted, row: 0, side: compact ? "below" : "above" },
    { state: S.SwitchCompleted, x: completed, row: 0, side: compact ? "above" : "right" },
    { state: S.SwitchFailed, x: fail, row: 1, side: "right" },
    { state: S.SwitchReversalPending, x: uncertain, row: 2, side: "below" },
    { state: S.SwitchReversed, x: reversed, row: 2, side: compact ? "above" : "right" },
  ];
}

/** The rows of the points, down from the main line; a phone leaves room for a name under the loop. */
function rowY(row: number, compact: boolean): number {
  return row === 0 ? 0 : row === 1 ? ROW_GAP : 2 * ROW_GAP + (compact ? HEAD_H + 2 : 0);
}

/** How far right the points reach past their last place: the name after it. */
function reach(ps: readonly Place[], t: YardType): number {
  return Math.max(...ps.map((p) => p.x + 8 + routeLabelW(p.state, t)));
}

/**
 * The track of a transition: along a row, straight; to a lower row, straight down from a state that leaves more than
 * one way downward (INITIATED, DEBIT_RESERVED to REVERSAL_PENDING) or on a 45 degree diagonal, then straight in.
 */
function edgePath(a: Point, b: Point, drop: boolean): Point[] {
  if (a.y === b.y || a.x === b.x) return [a, b];
  const dy = Math.abs(b.y - a.y);
  if (drop) return [a, { x: a.x, y: b.y }, b];
  return [a, { x: a.x + dy, y: b.y }, b];
}

function pathLength(p: readonly Point[]): number {
  let n = 0;
  for (let i = 1; i < p.length; i++) {
    const a = p[i - 1];
    const b = p[i];
    if (a !== undefined && b !== undefined) n += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return n;
}

/** The height of the points' plate. */
function junctionHeight(compact: boolean): number {
  return 2 + HEAD_H + LABEL_OFF + rowY(2, compact) + LABEL_OFF + HEAD_H + 2;
}

/**
 * The switch's points on a plate at (x, y), `w` wide, centred in it: a place for each state with its signal head and
 * name, and a track for each transition; `lead` joins the plate to the switch.
 */
function junction(x: number, y: number, w: number, t: YardType, lead: Point): JunctionGeo {
  const compact = w < 2 * PLATE_PAD + reach(places(t, false), t);
  const ps = places(t, compact);
  const inner = x + Math.max(PLATE_PAD, Math.floor((w - reach(ps, t)) / 2));
  const row0 = y + 2 + HEAD_H + LABEL_OFF;
  const nodes = ps.map((p): JunctionNode => {
    const at = { x: inner + p.x, y: row0 + rowY(p.row, compact) };
    const name = stateNames[p.state] ?? "";
    const bw = routeLabelW(p.state, t);
    const by = p.side === "above" ? at.y - LABEL_OFF - HEAD_H : p.side === "below" ? at.y + LABEL_OFF : at.y - HEAD_H / 2;
    return { state: p.state, at, box: box(at.x + 8, by, bw, HEAD_H), lines: [name] };
  });
  const place = (state: number): Point => nodes.find((n) => n.state === state)?.at ?? { x, y };
  const edges = diagramEdges.map((e): JunctionEdge => {
    const path = edgePath(place(e.from), place(e.to), e.to === SwitchState.SwitchReversalPending);
    return { path, length: pathLength(path) };
  });
  const points: JunctionPoints[] = [];
  for (const n of nodes) {
    const exits = diagramEdges.flatMap((e, i) => (e.from === n.state ? [i] : []));
    // The normal exit is the one that stays on the row; the rest diverge.
    const level = (i: number) => Number(edges[i]?.path.at(-1)?.y === n.at.y);
    exits.sort((a, b) => level(b) - level(a));
    if (exits.length > 1) points.push({ state: n.state, at: n.at, exits });
  }
  return {
    box: box(x, y, w, junctionHeight(compact)),
    nodes,
    edges,
    points,
    lead: [lead, { x: lead.x, y }],
  };
}

/** The beam from the bottom of each manifest down to `y` and along to the weighbridge's side. */
function beamOf(manifests: readonly Box[], weigh: Box): Point[][] {
  const y = weigh.y + weigh.h / 2;
  return manifests.map((m) => {
    const x = m.x + m.w / 2;
    const side = x < weigh.x ? weigh.x : weigh.x + weigh.w;
    return [{ x, y: m.y + m.h }, { x, y }, { x: side, y }];
  });
}

function wide(spec: YardSpec): YardGeometry {
  const t = DESK_TYPE;
  const car = carSize(t);
  const W = spec.width;
  const M = 8;
  const cx = Math.round(W / 2);
  const PH = plateHeight(t);
  const clientW = plateWidth(spec, NodeID.NodeClient, t);
  const pspW = plateWidth(spec, NodeID.NodePSP, t);
  const switchW = plateWidth(spec, NodeID.NodeSwitch, t);
  const top = M + 4;
  const y0 = top + PH / 2;
  const client = box(M, top, clientW, PH);
  const psp = box(cx - pspW / 2, top, pspW, PH);
  // The PSP's link down to the switch: two car places across it, clear of the cars on the links above and beside it.
  const run0 = Math.ceil(y0 + car.h / 2 + GAP);
  const mid = Math.ceil(run0 + car.h + GAP + car.h / 2);
  const sw = box(cx - switchW / 2, mid - PH / 2, switchW, PH);
  const note = plateBox(t, NOTE_CHARS, 2);
  const links: LinkGeo[] = [];
  links.push(
    linkGeo({
      link: 0,
      up: NodeID.NodeClient,
      down: NodeID.NodePSP,
      track: [{ x: client.x + client.w, y: y0 }, { x: psp.x, y: y0 }],
      slots: slotsAlong({ x: client.x + client.w + GAP, y: y0 }, { x: psp.x - GAP, y: y0 }, car),
      note: box(M, client.y + PH + t.line + 8, note.w, note.h),
    }),
  );
  links.push(
    linkGeo({
      link: 1,
      up: NodeID.NodePSP,
      down: NodeID.NodeSwitch,
      track: [{ x: cx, y: psp.y + PH }, { x: cx, y: sw.y }],
      slots: slotsAcross(cx, run0, car),
      // Right of the cars, under the panel's boards: a partition between the PSP and the switch is noted here.
      note: box(cx + ACROSS / 2 + car.w + GAP, run0 + car.h - note.h, note.w, note.h),
    }),
  );
  const below = Math.ceil(mid + car.h / 2 + 4);
  const plates: PlateGeo[] = [
    { ...sidePlate(NodeID.NodeClient, client, 0, t), tag: box(client.x, client.y + PH + 3, client.w, t.line + 1) },
    sidePlate(NodeID.NodePSP, psp, signalCount(spec, NodeID.NodePSP), t),
    // The switch's tag stands under its plate, between the deadline plates of its links to the banks.
    { node: NodeID.NodeSwitch, box: sw, signals: [], tag: box(cx - SWITCH_TAG_W / 2, below, SWITCH_TAG_W, t.line + 1), manifest: null, lock: { x: sw.x + sw.w, y: sw.y } },
  ];
  const sides = spec.banks.length === 1 ? [1] : [-1, 1];
  const rows = spec.manifestRows ?? MANIFEST_ROWS;
  const manifestW = plateBox(t, MANIFEST_CHARS, 1).w;
  const manifests: Box[] = [];
  spec.banks.slice(0, 2).forEach((node, i) => {
    const side = sides[i] ?? 1;
    const bw = plateWidth(spec, node, t);
    const plate = box(side < 0 ? M : W - M - bw, sw.y, bw, PH);
    const colX = side < 0 ? M : W - M - manifestW;
    const pg = plateGeo(node, plate, signalCount(spec, node), colX, manifestW, below, rows, t);
    plates.push(pg);
    if (pg.manifest !== null) manifests.push(pg.manifest);
    const inner = side < 0 ? sw.x : sw.x + sw.w;
    const outer = side < 0 ? plate.x + plate.w : plate.x;
    // The deadline plate under the link, near the switch that arms the deadline, clear of the switch's tag.
    const noteX = side < 0 ? cx - SWITCH_TAG_W / 2 - GAP - note.w : cx + SWITCH_TAG_W / 2 + GAP;
    links.push(
      linkGeo({
        link: linkTo(spec, node),
        up: NodeID.NodeSwitch,
        down: node,
        track: [{ x: inner, y: mid }, { x: outer, y: mid }],
        slots: slotsAlong({ x: inner + side * GAP, y: mid }, { x: outer - side * CLAMP_ROOM, y: mid }, car),
        note: box(noteX, below, note.w, note.h),
      }),
    );
  });
  const jx = M + manifestW + 2 * GAP;
  const jy = below + note.h + 4;
  const points = junction(jx, jy, W - 2 * jx, t, { x: cx, y: sw.y + PH });
  // The weighbridge in the corner under the payer's manifest, its beam under the points to the payee's.
  const weigh = plateBox(t, WEIGH_CHARS, 2);
  const weighbridge = box(M, Math.ceil(jy + points.box.h + 4 - weigh.h / 2), Math.min(weigh.w, jx - GAP - M), weigh.h);
  const key = box(W - M - KEY_W, M, KEY_W, KEY_H);
  const phaseBox = plateBox(t, PHASE_CHARS, 1);
  const phase = box(W - M - phaseBox.w, key.y + KEY_H + 4, phaseBox.w, phaseBox.h);
  const alarmW = Math.ceil(HEAD_ROOM + 24 * t.nameAdvance) + 2 * PLATE_PAD;
  const alarm = box(W - M - alarmW, phase.y + phase.h + 4, alarmW, t.nameLine + t.line + 10);
  return {
    orientation: "wide",
    width: W,
    height: weighbridge.y + weighbridge.h + M,
    type: t,
    car,
    plates: inOrder(spec, plates),
    links: byId(links),
    junction: points,
    alarm,
    phase,
    weighbridge,
    beam: beamOf(manifests, weighbridge),
    key,
  };
}

/**
 * The compact yard for a phone or a tablet: one spine from the client
 * through the PSP to the switch, each spine link one car long with its two
 * car places either side of the track and its deadline plate beside the
 * plate it leaves; the banks side by side under the switch, their deadline
 * plates beside the switch; the switch's points at the foot, the
 * weighbridge under them.
 */
function tall(spec: YardSpec): YardGeometry {
  const t = typeFor(spec.width);
  const car = carSize(t);
  const W = spec.width;
  const M = 8;
  const cx = Math.round(W / 2);
  const PH = plateHeight(t);
  // The alarm, when it sounds, stands over the client's row, which its veil dims.
  const alarm = box(M, M, W - 2 * M, t.nameLine + t.line + 10);
  const note = plateBox(t, NOTE_CHARS, 2);
  const plates: PlateGeo[] = [];
  const links: LinkGeo[] = [];
  /** A deadline plate at x beside a plate, at most `room` wide; a narrow one has a third line. */
  const by = (x: number, room: number, plate: Box): Box => {
    const w = Math.min(note.w, room);
    const h = w < note.w ? note.h + t.line : note.h;
    return box(x, plate.y + (PH - h) / 2, w, h);
  };
  const beside = (plate: Box): Box => by(M, plate.x - GAP - M, plate);
  /** A vertical link down the spine from the plate above to the next plate, one car long. */
  const spine = (link: number, up: number, down: number, above: Box): Box => {
    const run0 = above.y + PH + GAP;
    const pw = plateWidth(spec, down, t);
    const next = box(cx - pw / 2, run0 + car.h + GAP, pw, PH);
    links.push(
      linkGeo({
        link,
        up,
        down,
        track: [{ x: cx, y: above.y + PH }, { x: cx, y: next.y }],
        slots: slotsAcross(cx, run0, car),
        note: beside(above),
      }),
    );
    return next;
  };
  const clientW = plateWidth(spec, NodeID.NodeClient, t);
  const client = box(cx - clientW / 2, M, clientW, PH);
  // The phase plate right of the client, the client's tag under it.
  const phaseBox = plateBox(t, PHASE_CHARS, 1);
  const phaseX = client.x + client.w + GAP;
  const phase = box(phaseX, M, Math.min(phaseBox.w, W - M - phaseX), phaseBox.h);
  const psp = spine(0, NodeID.NodeClient, NodeID.NodePSP, client);
  const sw = spine(1, NodeID.NodePSP, NodeID.NodeSwitch, psp);
  plates.push({ ...sidePlate(NodeID.NodeClient, client, 0, t), tag: box(phaseX, phase.y + phase.h + 1, phase.w, t.line + 1) });
  plates.push(sidePlate(NodeID.NodePSP, psp, signalCount(spec, NodeID.NodePSP), t));
  const sh = t.line + 1;
  // The switch's tag sits under its plate, between the tracks that leave its corners for the banks.
  const swTag = box(sw.x, sw.y + PH + 2, sw.w, sh);
  plates.push({ node: NodeID.NodeSwitch, box: sw, signals: [], tag: swTag, manifest: null, lock: { x: sw.x + sw.w, y: sw.y } });
  const colW = (W - 2 * M - GAP) / 2;
  const runTop = swTag.y + sh + 4;
  const runBottom = runTop + 2 * car.h + 3 * GAP;
  const rows = spec.manifestRows ?? MANIFEST_ROWS;
  const banks = spec.banks.slice(0, 2);
  const sides = banks.length === 1 ? [1] : [0, 1];
  const manifests: Box[] = [];
  let bottom = runBottom;
  banks.forEach((node, i) => {
    const col = sides[i] ?? 1;
    const colX = M + col * (colW + GAP);
    const x = colX + colW / 2;
    const plate = box(colX, runBottom + GAP, colW, PH);
    const pg = plateGeo(node, plate, signalCount(spec, node), colX, colW, plate.y + PH + 4, rows, t);
    plates.push(pg);
    if (pg.manifest !== null) {
      manifests.push(pg.manifest);
      bottom = Math.max(bottom, pg.manifest.y + pg.manifest.h);
    }
    // Each bank's deadline plate stands beside the switch, on the bank's side.
    const right = sw.x + sw.w + GAP;
    const noteBox = col === 0 ? beside(sw) : by(right, W - M - right, sw);
    const corner = col === 0 ? sw.x : sw.x + sw.w;
    links.push(
      linkGeo({
        link: linkTo(spec, node),
        up: NodeID.NodeSwitch,
        down: node,
        track: [{ x: corner, y: sw.y + PH }, { x, y: runTop - 8 }, { x, y: plate.y }],
        slots: [box(x - car.w / 2, runTop, car.w, car.h), box(x - car.w / 2, runTop + car.h + GAP, car.w, car.h)],
        note: noteBox,
      }),
    );
  });
  const points = junction(M, bottom + GAP, W - 2 * M, t, { x: cx, y: bottom + GAP });
  const weigh = plateBox(t, WEIGH_CHARS, 2);
  const weighbridge = box(M, points.box.y + points.box.h + 4, Math.min(weigh.w, W - 2 * M - 64 - GAP), weigh.h);
  // The key's corner at the foot, right of the weighbridge, as wide as it leaves.
  const keyW = Math.min(KEY_W, W - 2 * M - weighbridge.w - GAP);
  return {
    orientation: "tall",
    width: W,
    height: weighbridge.y + weighbridge.h + M,
    type: t,
    car,
    plates: inOrder(spec, plates),
    links: byId(links),
    junction: points,
    alarm,
    phase,
    weighbridge,
    beam: [],
    key: box(W - M - keyW, weighbridge.y + weighbridge.h - KEY_H, keyW, KEY_H),
  };
}
