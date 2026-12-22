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
/** A phone: no label under 11 px, so the yard still fits a first screen above the step list. */
export const PHONE_TYPE: YardType = { font: 11, advance: 6.6, line: 12, name: 13, nameAdvance: 7.8, nameLine: 15, route: 11, routeAdvance: 6.8 };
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
  /**
   * The station's role as its nameplate writes it under the name: one line, or two where one would not fit the plate
   * or would leave a bank's link fewer than two car places ("payer and" over "payee bank"); none where it has none.
   */
  readonly role: readonly string[];
  /** One per signal, in the order of the station's signals: the signal head at the left, the state's name after it. */
  readonly signals: readonly Box[];
  /**
   * Where the station's status tag goes: down, restarted, clock jump; at a bank also the label of the clamp at its
   * buffer stop, a framed plate first in the bank's column, under the clamp in a wide yard and under the bank's plate in
   * a tall one.
   */
  readonly tag: Box;
  /** The bank's manifest plate (its ledger rows), null for other stations. */
  readonly manifest: Box | null;
  /** Where the lock that closes on a commit is drawn: the plate's top right corner. */
  readonly lock: Point;
  /**
   * Where a bank's tag says "committed" while the tag's place holds the clamp's label: just above the plate, ending
   * at its lock, in a wide yard; just above the clamp's label in a tall one. Null for other stations, whose tag place
   * says it, and where a tall yard's tag is too narrow for the word.
   */
  readonly committed: Box | null;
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
  /**
   * Where each section shows its direction: an arrowhead on the request section (pointing to the down station) and
   * one on the reply section (pointing back), side by side on the longest stretch of track no car place covers.
   */
  readonly arrows: { readonly request: Arrow; readonly reply: Arrow };
  /**
   * The place of a car that ran through an open buffer stop into its station: the last place, moved up to the station
   * across the clamp's place on a level link, and up to the clamp's bar on one that runs down, where the bar would
   * cross the car's words.
   */
  readonly stand: Box;
  /** The link's ends. */
  readonly upEnd: Point;
  readonly downEnd: Point;
  /** The buffer stop at the down end, where a car a tombstone refuses is turned back. */
  readonly buffer: Point;
  /**
   * The clamp at the buffer stop: its centre, the unit direction of the track into the station, the centre of its
   * lock beside the bar, and the box its bar and lock cover, which no car place comes near, so a car on the link never
   * runs over it.
   */
  readonly clamp: { readonly at: Point; readonly ux: number; readonly uy: number; readonly lock: Point; readonly box: Box };
  /** The stub from the clamp's bar down to its label, the bank's tag plate under it in a wide yard; null in a tall one, where the label stands under the bank's plate. */
  readonly leader: readonly [Point, Point] | null;
}

/** An arrowhead on a section: its centre and the unit direction it points in. */
export interface Arrow {
  readonly x: number;
  readonly y: number;
  readonly ux: number;
  readonly uy: number;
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
  /** The instrument plate the points are drawn on, titled; the names are in the yard type's route size. */
  readonly box: Box;
  /** The plate's title, what the points show: at its top left, or on a phone on two lines under the last siding. */
  readonly title: { readonly at: Point; readonly lines: readonly string[] };
  readonly nodes: readonly JunctionNode[];
  readonly edges: readonly JunctionEdge[];
  readonly points: readonly JunctionPoints[];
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
  /**
   * The panel's alarm plate, where a violation is named beside its lamp; in a tall yard only the lamp, in the panel's
   * top corner, the violation's words being in the page's verdict under the yard.
   */
  readonly alarm: Box;
  /** The simulator's phase: a plate of the run at the panel's top right in a wide yard; a tall yard leaves it to the text alternative. */
  readonly phase: Box | null;
  /** The weighbridge: the run's conservation after the event, a plate under both banks' manifests. */
  readonly weighbridge: Box;
  /** The stubs that join each manifest to the weighbridge under it, as polylines. */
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
export const HEAD_W = 14;
export const HEAD_H = 20;
export const HEAD_ROOM = HEAD_W + 6;
const SIGNAL_CHARS = 16;
/** A deadline plate: its signal head, then up to 22 characters a line, two lines. */
const NOTE_CHARS = 25;
/** A manifest: "receivable -105,312.23" and room to spare. */
const MANIFEST_CHARS = 22;
export const MANIFEST_ROWS = 5;
/** The weighbridge, on one line: "consequence: unbalanced, drift +105,312.23 INR". */
const WEIGH_CHARS = 46;
/** The phase plate: its title, then "quiesce: payments settle". */
const PHASE_CHARS = 24;
/** The centre lines of a link's two sections stand this far either side of the link's centre line: 8 px of panel between two 6 px tracks. */
export const TRACK_OFFSET = 7;
/** A section stops this far short of the plates at its ends: its ends show. */
export const SECTION_GAP = 8;
/** A section's arrowhead: its length along the track and its half width across it. */
export const ARROW_L = 8;
export const ARROW_HALF = 5;
/**
 * The clamp at a buffer stop: half its bar's length across the sections, how far inside the link's end its bar
 * stands, and the side of the lock square beside the bar.
 */
export const CLAMP_HALF = 16;
const CLAMP_IN = 6;
export const CLAMP_LOCK = 14;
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
const ACROSS = 28;
/** In a tall yard, how far right of its plate's left edge a bank's track runs in. */
const ENTRY = 12;
/** Half the clamp's bar (renderer.ts BAR_W), and half the dashed outline of its empty place (renderer.ts CLAMP_EDGE). */
const BAR_HALF = 4;
const OUTLINE_HALF = 1.5;
/** Half a track's width (renderer.ts TRACK_W). */
const TRACK_HALF = 3;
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

function plateWidth(spec: YardSpec, node: number, t: YardType, role: readonly string[] = roleOf(spec, node)): number {
  const p = spec.plates.find((q) => q.node === node);
  return Math.ceil(Math.max(50, (p?.name.length ?? 0) * t.nameAdvance, ...role.map((l) => l.length * t.advance))) + 2 * PLATE_PAD;
}

/** A station's role on one line, or none. */
function roleOf(spec: YardSpec, node: number): string[] {
  const role = spec.plates.find((q) => q.node === node)?.role ?? "";
  return role === "" ? [] : [role];
}

/** A role broken at the space that leaves its longer line shortest: "payer and payee bank" as "payer and", "payee bank". */
export function wrapRole(role: string): string[] {
  let best = [role];
  for (let i = role.indexOf(" "); i > 0; i = role.indexOf(" ", i + 1)) {
    const two = [role.slice(0, i), role.slice(i + 1)];
    if (Math.max(...two.map((l) => l.length)) < Math.max(...best.map((l) => l.length))) best = two;
  }
  return best;
}

/** A nameplate's height: its name and its role's lines, at least one. */
function plateH(t: YardType, role: readonly string[]): number {
  return plateHeight(t) + Math.max(0, role.length - 1) * t.line;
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
 * cut from both ends, so a section's ends show against the plates. At a bend the corner is mitred, so each stretch of
 * the section runs parallel to the centre line's, d from it.
 */
function offset(points: readonly Point[], d: number): Point[] {
  const out: Point[] = [];
  const at = (i: number): Point => points[Math.max(0, Math.min(points.length - 1, i))] ?? { x: 0, y: 0 };
  const last = points.length - 1;
  /** The unit normal, to the left of travel, of the stretch from point i to point i + 1. */
  const normal = (i: number): Point => {
    const a = at(i);
    const b = at(i + 1);
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    return { x: (b.y - a.y) / len, y: -(b.x - a.x) / len };
  };
  for (let i = 0; i <= last; i++) {
    const p = at(i);
    if (i > 0 && i < last) {
      const n1 = normal(i - 1);
      const n2 = normal(i);
      const k = d / (1 + n1.x * n2.x + n1.y * n2.y);
      out.push({ x: p.x + (n1.x + n2.x) * k, y: p.y + (n1.y + n2.y) * k });
      continue;
    }
    const n = normal(i === 0 ? 0 : last - 1);
    // Along the stretch: n turned back a quarter, into the line at the start and out of it at the end.
    const cut = i === 0 ? SECTION_GAP : -SECTION_GAP;
    out.push({ x: p.x + n.x * d - n.y * cut, y: p.y + n.y * d + n.x * cut });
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
  /** The top of the clamp's label straight under the clamp, where there is one. */
  readonly labelTop?: number;
}

function linkGeo(p: LinkParts): LinkGeo {
  const first = p.track[0] ?? { x: 0, y: 0 };
  const last = p.track.at(-1) ?? first;
  const prev = p.track.at(-2) ?? first;
  const len = Math.hypot(last.x - prev.x, last.y - prev.y) || 1;
  const ux = (last.x - prev.x) / len;
  const uy = (last.y - prev.y) / len;
  const at = { x: last.x - ux * CLAMP_IN, y: last.y - uy * CLAMP_IN };
  // The lock stands beside the bar: above it on a level link, right of it on one that runs down, away from the
  // clamp's label under it.
  const level = Math.abs(ux) >= Math.abs(uy);
  const px = level ? 0 : 1;
  const py = level ? -1 : 0;
  const off = CLAMP_HALF + CLAMP_LOCK / 2 + 2;
  const lock = { x: at.x + px * off, y: at.y + py * off };
  const r = CLAMP_LOCK / 2;
  // The bar runs across the track (along the lock's side), CLAMP_HALF each way, and is a lock's width along it.
  const xs = [at.x - Math.abs(px) * CLAMP_HALF - Math.abs(ux) * r, at.x + Math.abs(px) * CLAMP_HALF + Math.abs(ux) * r, lock.x - r, lock.x + r];
  const ys = [at.y - Math.abs(py) * CLAMP_HALF - Math.abs(uy) * r, at.y + Math.abs(py) * CLAMP_HALF + Math.abs(uy) * r, lock.y - r, lock.y + r];
  const clampBox = box(Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  return {
    link: p.link,
    up: p.up,
    down: p.down,
    track: p.track,
    request: offset(p.track, TRACK_OFFSET),
    reply: offset(p.track, -TRACK_OFFSET),
    slots: p.slots,
    note: p.note,
    arrows: arrowsOf(p.track, [...p.slots, clampBox]),
    // On a level link the bar crosses the car's end, past its words; on one that runs down it would cross the car's
    // last line, so there the car stands with its leading edge at the bar's outline.
    stand: standOf(p.slots.at(-1), level ? last : { x: at.x - ux * (BAR_HALF + OUTLINE_HALF), y: at.y - uy * (BAR_HALF + OUTLINE_HALF) }, ux, uy),
    upEnd: first,
    downEnd: last,
    buffer: last,
    clamp: { at, ux, uy, lock, box: clampBox },
    // Down from the bar's end nearest the label: under the clamp on a level link, from its left end on one that runs down.
    leader: p.labelTop === undefined ? null : level ? [{ x: at.x, y: at.y + CLAMP_HALF }, { x: at.x, y: p.labelTop }] : [{ x: at.x - CLAMP_HALF + 3, y: at.y + BAR_HALF }, { x: at.x - CLAMP_HALF + 3, y: p.labelTop }],
  };
}

/** The last car place moved along the track until its leading edge is 2 px short of `end`: the station, or the clamp's bar. */
function standOf(slot: Box | undefined, end: Point, ux: number, uy: number): Box {
  if (slot === undefined) return box(end.x, end.y, 0, 0);
  const lead = (ux > 0 ? slot.x + slot.w : ux < 0 ? -slot.x : 0) + (uy > 0 ? slot.y + slot.h : uy < 0 ? -slot.y : 0);
  const to = (ux > 0 ? end.x : ux < 0 ? -end.x : 0) + (uy > 0 ? end.y : uy < 0 ? -end.y : 0) - 2;
  const d = Math.max(0, to - lead);
  return box(slot.x + Math.sign(ux) * d, slot.y + Math.sign(uy) * d, slot.w, slot.h);
}

/**
 * How far along the track an arrowhead's centre stays from a bend: its half length, the most a mitred section's
 * corner stands along the track from the centre line's (a right angle's TRACK_OFFSET), and room, so each head lies
 * on a straight stretch of its section.
 */
const BEND_CLEAR = ARROW_L / 2 + TRACK_OFFSET + 4;

/**
 * The arrowheads of a link's two sections: at the middle of the longest stretch of the link's centre line that no car
 * place, the clamp, a section's end, or a bend covers, each on its section, pointing the way its messages go.
 */
function arrowsOf(track: readonly Point[], covers: readonly Box[]): { request: Arrow; reply: Arrow } {
  const clear = ARROW_L / 2 + 4;
  const bends = track.slice(1, -1).map((_, i) => pathLength(track.slice(0, i + 2)));
  const near = (q: Point, c: number) => covers.some((b) => q.x >= b.x - c && q.x <= b.x + b.w + c && q.y >= b.y - c && q.y <= b.y + b.h + c);
  // The two arrowheads stand either side of the centre line: each clear of every car place.
  const hit = (q: Point, ux: number, uy: number) => near(q, clear) || near({ x: q.x + uy * TRACK_OFFSET, y: q.y - ux * TRACK_OFFSET }, ARROW_HALF + 3) || near({ x: q.x - uy * TRACK_OFFSET, y: q.y + ux * TRACK_OFFSET }, ARROW_HALF + 3);
  const total = pathLength(track);
  let best = { from: 0, to: 0 };
  let run = -1;
  for (let d = SECTION_GAP + clear; d <= total - SECTION_GAP - clear; d++) {
    const here = along(track, d);
    const free = !hit(here.at, here.ux, here.uy) && bends.every((b) => Math.abs(d - b) >= BEND_CLEAR);
    if (free && run < 0) run = d;
    if ((!free || d + 1 > total - SECTION_GAP - clear) && run >= 0) {
      const end = free ? d : d - 1;
      if (end - run > best.to - best.from) best = { from: run, to: end };
      run = -1;
    }
  }
  const mid = along(track, (best.from + best.to) / 2);
  const { ux, uy } = mid;
  // Request to the left of travel (offset), reply to its right, as the sections are drawn.
  return {
    request: { x: mid.at.x + uy * TRACK_OFFSET, y: mid.at.y - ux * TRACK_OFFSET, ux, uy },
    reply: { x: mid.at.x - uy * TRACK_OFFSET, y: mid.at.y + ux * TRACK_OFFSET, ux: -ux, uy: -uy },
  };
}

/** The point `d` along a polyline and the unit direction there. */
function along(pts: readonly Point[], d: number): { at: Point; ux: number; uy: number } {
  let left = d;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    if (a === undefined || b === undefined) continue;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len === 0) continue;
    const ux = (b.x - a.x) / len;
    const uy = (b.y - a.y) / len;
    if (left <= len || i === pts.length - 1) {
      const u = Math.min(left, len);
      return { at: { x: a.x + ux * u, y: a.y + uy * u }, ux, uy };
    }
    left -= len;
  }
  return { at: pts[0] ?? { x: 0, y: 0 }, ux: 1, uy: 0 };
}

/**
 * A station's column from `top`: its signals and its tag under them; a bank's column starts with its tag, a framed
 * plate tall enough for the clamp's label, then its signals and its manifest.
 */
function plateGeo(node: number, plate: Box, role: readonly string[], signals: number, x: number, w: number, top: number, rows: number, t: YardType): PlateGeo {
  const sh = HEAD_H;
  const bank = node >= NodeID.FirstBank;
  const tagH = bank ? tagHeight(t) : t.line + 1;
  const first = bank ? top + tagH + 2 : top;
  const boxes: Box[] = [];
  for (let i = 0; i < signals; i++) boxes.push(box(x, first + i * (sh + 2), Math.min(w, signalW(t)), sh));
  const tagY = bank ? top : first + signals * (sh + 2);
  const after = first + signals * (sh + 2) + (bank ? 2 : tagH + 4);
  const m = plateBox(t, MANIFEST_CHARS, Math.min(rows, MANIFEST_ROWS) + 1);
  return {
    node,
    box: plate,
    role,
    signals: boxes,
    tag: box(x, tagY, w, tagH),
    // As wide as the column, or as its longest line where the column is narrower (a wide yard's).
    manifest: bank ? box(x, after, w >= m.w - 2 ? w : m.w, m.h) : null,
    lock: { x: plate.x + plate.w, y: plate.y },
    committed: null,
  };
}

/** The word a bank's commit says beside its lock while its tag labels the clamp (PlateGeo.committed). */
export const COMMITTED = "committed";

/** The box of COMMITTED in the yard's type, as tall as its line: a tag's text, unframed. */
function committedSize(t: YardType): { w: number; h: number } {
  return { w: Math.ceil(COMMITTED.length * t.advance), h: t.line };
}

/** Just above a wide yard's bank plate, ending 1 px short of its lock's corner, 1 px clear of the plate. */
function committedAbove(plate: Box, t: YardType): Box {
  const c = committedSize(t);
  return box(plate.x + plate.w - c.w - 1, plate.y - c.h - 1, c.w, c.h);
}

/** Just above a tall yard's tag (the clamp's label), at its left, where the tag is wide enough for the word. */
function committedOver(tag: Box, t: YardType): Box | null {
  const c = committedSize(t);
  return c.w <= tag.w ? box(tag.x, tag.y - c.h - 2, c.w, c.h) : null;
}

/** A bank's tag: a framed plate of one line. */
export function tagHeight(t: YardType): number {
  return t.line + 8;
}

/** A station whose signals sit to the right of its plate, and its tag under them. */
function sidePlate(spec: YardSpec, node: number, plate: Box, t: YardType): PlateGeo {
  return plateGeo(node, plate, roleOf(spec, node), signalCount(spec, node), plate.x + plate.w + GAP, signalW(t), plate.y, 0, t);
}

/**
 * Where a state's name stands: above or below its place on the track, after it on the track's own line, or above
 * ("high") or below ("deep") it on a second line, clear of the names nearer to the track.
 */
type Side = "above" | "high" | "below" | "deep" | "right";

interface Place {
  readonly state: number;
  readonly x: number;
  /** 0 the main line, 1 the siding of CREDIT_UNCERTAIN and FAILED, 2 the siding to REVERSED. */
  readonly row: number;
  readonly side: Side;
  /** The signal head stands just left of the state's place, its name running on from it, rather than both after it. */
  readonly back?: boolean;
  /** How far after the place its signal head stands, where not just after it: clear of a leg that leaves it on a diagonal. */
  readonly off?: number;
  /** How far a leg up from the state runs along its row before it rises: the loop's flat bottom, its name under it. */
  readonly run?: number;
}

/** The width of a state's signal head and name. */
function routeLabelW(state: number, t: YardType): number {
  return Math.ceil(HEAD_ROOM + (stateNames[state] ?? "").length * t.routeAdvance);
}

/** Where a state's label starts, from its place: after it, or with its head just left of it. */
function labelOffset(p: Place): number {
  return p.back === true ? -(HEAD_W + 2) : (p.off ?? 8);
}

/** The title of the points' plate. */
const JUNCTION_TITLE = "switch points: txn state";
/** Between two names, or a name and a track that crosses its row. */
const NAME_GAP = 4;
/**
 * A name on a siding's own line after a state that the route leaves on a diagonal up to the main line: its signal
 * head this far after the place, so the diagonal (rising a pixel a pixel, TRACK_HALF wide each side) has climbed
 * clear of the head's top before it.
 */
const CLEAR_DIAGONAL = 16;
/** On a phone, the level stretch of FAILED's siding after the diagonal that leaves INITIATED. */
const SIDING_RUN = 12;

/**
 * Where each state stands on the points, from the left of the track: the main line INITIATED, DEBIT_RESERVED,
 * CREDIT_POSTED, COMPLETED; FAILED on a siding off INITIATED; CREDIT_UNCERTAIN on a loop from DEBIT_RESERVED back to
 * CREDIT_POSTED; REVERSAL_PENDING and REVERSED on the siding under them. Each state is placed as far left as the names
 * before it allow. `compact` (a phone) writes the main line's first three names over it, in order, and COMPLETED's
 * under its end, and the sidings' names under their track, most with the signal head just left of the state's
 * place, so the points fit a narrow screen.
 */
function places(t: YardType, compact: boolean): Place[] {
  const S = SwitchState;
  const w = (state: number) => routeLabelW(state, t);
  const after = (x: number, state: number) => x + 8 + w(state);
  if (compact) {
    const back = HEAD_W + 2;
    // The right end of a name whose head stands just left of its place.
    const end = (x: number, state: number) => x - back + w(state);
    const init = back;
    // FAILED at the end of a short level stretch after the diagonal off INITIATED, so its siding reads as track.
    const fail = init + ROW_GAP + SIDING_RUN;
    // DEBIT_RESERVED's drop to REVERSAL_PENDING passes clear of FAILED's name.
    const reserved = Math.ceil(Math.max(end(fail, S.SwitchFailed) + TRACK_HALF, end(init, S.SwitchInitiated) + back) + NAME_GAP);
    const uncertain = reserved + ROW_GAP + 2;
    // The loop runs on under the line past CREDIT_UNCERTAIN, over its name, before it rises to CREDIT_POSTED.
    const run = ROW_GAP;
    // CREDIT_POSTED's name over the line after DEBIT_RESERVED's, right of where the loop through CREDIT_UNCERTAIN
    // rejoins it.
    const posted = Math.max(uncertain + run + ROW_GAP + 18, Math.ceil(end(reserved, S.SwitchDebitReserved) + NAME_GAP + back));
    const reversed = Math.ceil(end(uncertain, S.SwitchReversalPending) + NAME_GAP + back);
    // The main line runs on past CREDIT_POSTED to COMPLETED, whose name stands under the line's end and ends with the
    // longest of the names over it and under the last siding.
    const right = Math.max(end(posted, S.SwitchCreditPosted), end(reversed, S.SwitchReversed));
    const completed = Math.max(posted + back, Math.floor(right - w(S.SwitchCompleted) + back));
    return [
      { state: S.SwitchInitiated, x: init, row: 0, side: "above", back: true },
      { state: S.SwitchDebitReserved, x: reserved, row: 0, side: "above", back: true },
      { state: S.SwitchCreditUncertain, x: uncertain, row: 1, side: "below", run },
      { state: S.SwitchCreditPosted, x: posted, row: 0, side: "above", back: true },
      { state: S.SwitchCompleted, x: completed, row: 0, side: "below", back: true },
      { state: S.SwitchFailed, x: fail, row: 1, side: "below", back: true },
      { state: S.SwitchReversalPending, x: uncertain, row: 2, side: "below", back: true },
      { state: S.SwitchReversed, x: Math.max(reversed, completed), row: 2, side: "below", back: true },
    ];
  }
  const init = 0;
  const fail = init + ROW_GAP + 14;
  const reserved = Math.max(after(init, S.SwitchInitiated) - 2, after(fail, S.SwitchFailed) + 6);
  // The loop runs level for a row's gap under the main line before CREDIT_UNCERTAIN, so it reads as a loop.
  const uncertain = reserved + 2 * ROW_GAP;
  const posted = Math.max(after(reserved, S.SwitchDebitReserved) + 4, uncertain + ROW_GAP + 20);
  const completed = after(posted, S.SwitchCreditPosted) + 4;
  const reversed = Math.max(completed, after(uncertain, S.SwitchReversalPending) + 2);
  return [
    { state: S.SwitchInitiated, x: init, row: 0, side: "above" },
    { state: S.SwitchDebitReserved, x: reserved, row: 0, side: "above" },
    { state: S.SwitchCreditUncertain, x: uncertain, row: 1, side: "right", off: CLEAR_DIAGONAL },
    { state: S.SwitchCreditPosted, x: posted, row: 0, side: "above" },
    { state: S.SwitchCompleted, x: completed, row: 0, side: "right" },
    { state: S.SwitchFailed, x: fail, row: 1, side: "right" },
    { state: S.SwitchReversalPending, x: uncertain, row: 2, side: "below" },
    { state: S.SwitchReversed, x: reversed, row: 2, side: "right" },
  ];
}

/** The rows of the points, apart, down from the main line; a phone leaves room for the names under the first siding. */
function rowY(row: number, compact: boolean): number {
  return row === 0 ? 0 : row === 1 ? ROW_GAP : compact ? ROW_GAP + LABEL_OFF + HEAD_H + 4 : 2 * ROW_GAP;
}

/** How far right the points reach past their first place's left: the name after the last one. */
function reach(ps: readonly Place[], t: YardType): number {
  return Math.max(...ps.map((p) => p.x + labelOffset(p) + routeLabelW(p.state, t)));
}

/**
 * The track of a transition: along a row, straight; to a lower row, straight down from a state that leaves more than
 * one way downward (INITIATED, DEBIT_RESERVED to REVERSAL_PENDING) or on a 45 degree diagonal, then straight in; up
 * to a higher row, `run` along its own row first, then on a 45 degree diagonal.
 */
function edgePath(a: Point, b: Point, drop: boolean, run: number): Point[] {
  if (a.y === b.y || a.x === b.x) return [a, b];
  const dy = Math.abs(b.y - a.y);
  if (drop) return [a, { x: a.x, y: b.y }, b];
  if (run > 0 && b.y < a.y) return [a, { x: a.x + run, y: a.y }, { x: a.x + run + dy, y: b.y }, b];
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

/**
 * From the top of the points' plate to the main line: the title, then the names above the line; on a phone the names
 * alone, the title written under the sidings instead.
 */
function headroom(t: YardType, compact: boolean): number {
  return compact ? 2 + HEAD_H + LABEL_OFF : 4 + t.line + 2 + HEAD_H + LABEL_OFF;
}

/** The height of the points' plate; on a phone the title's two lines under the last siding. */
function junctionHeight(t: YardType, compact: boolean): number {
  return headroom(t, compact) + rowY(2, compact) + LABEL_OFF + (compact ? Math.max(HEAD_H, 2 * t.line) : HEAD_H) + 2;
}

/**
 * The switch's points on a plate at (x, y), `w` wide, centred in it under its title: a place for each state with its
 * signal head and name, and a track for each transition.
 */
function junction(x: number, y: number, w: number, t: YardType): JunctionGeo {
  const compact = w < 2 * PLATE_PAD + reach(places(t, false), t);
  const ps = places(t, compact);
  // On a phone the first signal head stands close to the plate's edge.
  const inner = x + Math.max(compact ? 4 : PLATE_PAD, Math.floor((w - reach(ps, t)) / 2));
  const row0 = y + headroom(t, compact);
  const nodes = ps.map((p): JunctionNode => {
    const at = { x: inner + p.x, y: row0 + rowY(p.row, compact) };
    const name = stateNames[p.state] ?? "";
    const bw = routeLabelW(p.state, t);
    const above = at.y - LABEL_OFF - HEAD_H;
    const below = at.y + LABEL_OFF;
    const by = { above, high: above - HEAD_H - 2, below, deep: below + HEAD_H + 2, right: at.y - HEAD_H / 2 }[p.side];
    return { state: p.state, at, box: box(at.x + labelOffset(p), by, bw, HEAD_H), lines: [name] };
  });
  const place = (state: number): Point => nodes.find((n) => n.state === state)?.at ?? { x, y };
  const runOf = (state: number): number => ps.find((p) => p.state === state)?.run ?? 0;
  const edges = diagramEdges.map((e): JunctionEdge => {
    const path = edgePath(place(e.from), place(e.to), e.to === SwitchState.SwitchReversalPending, runOf(e.from));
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
  // On a phone the title stands under the last siding, left of REVERSAL_PENDING's name, on two lines.
  const title = compact
    ? { at: { x: x + PLATE_PAD, y: row0 + rowY(2, compact) + LABEL_OFF }, lines: ["switch points:", "txn state"] }
    : { at: { x: x + PLATE_PAD, y: y + 4 }, lines: [JUNCTION_TITLE] };
  return {
    box: box(x, y, w, junctionHeight(t, compact)),
    title,
    nodes,
    edges,
    points,
  };
}

/** The stub from the bottom of each manifest straight down to the weighbridge under it. */
function beamOf(manifests: readonly Box[], weigh: Box): Point[][] {
  return manifests.map((m) => {
    const x = m.x + m.w / 2;
    return [{ x, y: m.y + m.h }, { x, y: weigh.y }];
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
      // 2 px under the client's tag, so the payer bank's "committed" has its line between this plate and the bank's.
      note: box(M, client.y + PH + 3 + t.line + 1 + 2, note.w, note.h),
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
    { ...sidePlate(spec, NodeID.NodeClient, client, t), tag: box(client.x, client.y + PH + 3, client.w, t.line + 1) },
    sidePlate(spec, NodeID.NodePSP, psp, t),
    // The switch's tag stands under its plate, between the deadline plates of its links to the banks.
    { node: NodeID.NodeSwitch, box: sw, role: roleOf(spec, NodeID.NodeSwitch), signals: [], tag: box(cx - SWITCH_TAG_W / 2, below, SWITCH_TAG_W, t.line + 1), manifest: null, lock: { x: sw.x + sw.w, y: sw.y }, committed: null },
  ];
  const sides = spec.banks.length === 1 ? [1] : [-1, 1];
  const rows = spec.manifestRows ?? MANIFEST_ROWS;
  const manifestW = plateBox(t, MANIFEST_CHARS, 1).w;
  const manifests: Box[] = [];
  spec.banks.slice(0, 2).forEach((node, i) => {
    const side = sides[i] ?? 1;
    const inner = side < 0 ? sw.x : sw.x + sw.w;
    // The link's room for car places between the switch and a plate bw wide at the yard's edge.
    const run = (bw: number) => Math.abs(inner - (side < 0 ? M + bw : W - M - bw)) - GAP - CLAMP_ROOM;
    // A bank paying itself, "payer and payee bank", writes its role on two lines where one would leave its link fewer
    // than two car places; the yard has room over its plate, at the right with nothing left of the switch.
    const one = roleOf(spec, node);
    const short = run(plateWidth(spec, node, t, one)) < MAX_SLOTS * car.w + (MAX_SLOTS - 1) * GAP;
    const role = spec.banks.length === 1 && short ? one.flatMap(wrapRole) : one;
    const bw = plateWidth(spec, node, t, role);
    const ph = plateH(t, role);
    // Centred on the link's track, so a two-line role's plate reaches above and below the switch's.
    const plate = box(side < 0 ? M : W - M - bw, mid - ph / 2, bw, ph);
    const colX = side < 0 ? M : W - M - manifestW;
    const pg = { ...plateGeo(node, plate, role, signalCount(spec, node), colX, manifestW, below, rows, t), committed: committedAbove(plate, t) };
    plates.push(pg);
    if (pg.manifest !== null) manifests.push(pg.manifest);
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
        labelTop: pg.tag.y,
      }),
    );
  });
  const jx = M + manifestW + 2 * GAP;
  const jy = below + note.h + 4;
  const points = junction(jx, jy, W - 2 * jx, t);
  // The weighbridge under both manifests and the points, across the yard, each manifest standing on it.
  const weighY = Math.ceil(Math.max(points.box.y + points.box.h, ...manifests.map((m) => m.y + m.h)) + 4);
  const weighbridge = box(M, weighY, W - 2 * M, plateBox(t, WEIGH_CHARS, 1).h);
  const key = box(W - M - KEY_W, M, KEY_W, KEY_H);
  const phaseBox = plateBox(t, PHASE_CHARS, 2);
  const phase = box(W - M - phaseBox.w, key.y + KEY_H + 4, phaseBox.w, phaseBox.h);
  const alarmW = Math.ceil(HEAD_ROOM + 24 * t.nameAdvance) + 2 * PLATE_PAD;
  // Left of the phase plate, under the PSP's row: over the PSP's link, whose cars an alarm takes away.
  const alarm = box(phase.x - GAP - alarmW, top + PH + 4, alarmW, alarmHeight(t));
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
 * plates beside the switch; the weighbridge under both banks' manifests;
 * the switch's points under it; and at the foot the run's phase plate, where
 * the alarm stands when it sounds, beside the key's corner.
 */
function tall(spec: YardSpec): YardGeometry {
  const t = typeFor(spec.width);
  const car = carSize(t);
  const W = spec.width;
  const M = 8;
  const cx = Math.round(W / 2);
  const PH = plateHeight(t);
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
  const psp = spine(0, NodeID.NodeClient, NodeID.NodePSP, client);
  const sw = spine(1, NodeID.NodePSP, NodeID.NodeSwitch, psp);
  // The key's corner at the top right, and the client's tag between it and the client's plate.
  const keyW = Math.min(KEY_W, W - M - (client.x + client.w + 2 * GAP + 48));
  const key = box(W - M - keyW, M, keyW, KEY_H);
  const clientTagX = client.x + client.w + GAP;
  plates.push({ ...sidePlate(spec, NodeID.NodeClient, client, t), tag: box(clientTagX, client.y + (PH - t.line - 1) / 2, key.x - GAP - clientTagX, t.line + 1) });
  plates.push(sidePlate(spec, NodeID.NodePSP, psp, t));
  const sh = t.line + 1;
  // The switch's tag sits under its plate, between the tracks that leave its corners for the banks.
  const swTag = box(sw.x, sw.y + PH + 2, sw.w, sh);
  plates.push({ node: NodeID.NodeSwitch, box: sw, role: roleOf(spec, NodeID.NodeSwitch), signals: [], tag: swTag, manifest: null, lock: { x: sw.x + sw.w, y: sw.y }, committed: null });
  const colW = (W - 2 * M - GAP) / 2;
  const runTop = swTag.y + sh + 4;
  // The bank's plate stands a clamp's room under its second car place.
  const runBottom = runTop + 2 * car.h + CLAMP_ROOM;
  const rows = spec.manifestRows ?? MANIFEST_ROWS;
  const banks = spec.banks.slice(0, 2);
  const sides = banks.length === 1 ? [1] : [0, 1];
  const manifests: Box[] = [];
  let bottom = runBottom;
  banks.forEach((node, i) => {
    const col = sides[i] ?? 1;
    const colX = M + col * (colW + GAP);
    const x = colX + colW / 2;
    // The bank's plate from just left of the track's end to the column's right; its tag (the clamp's label) left of
    // it, in its row, under the clamp.
    const pw = colX + colW - (x - ENTRY);
    // A role too long for the plate's line takes two ("payer and payee bank" on a phone).
    const one = roleOf(spec, node);
    const role = plateWidth(spec, node, t, one) > pw ? one.flatMap(wrapRole) : one;
    const plate = box(x - ENTRY, runBottom + GAP, pw, plateH(t, role));
    const column = plateGeo(node, plate, role, signalCount(spec, node), colX, colW, plate.y + plate.h + 4 - tagHeight(t) - 2, rows, t);
    const tag = box(colX, plate.y + (plate.h - tagHeight(t)) / 2, plate.x - 4 - colX, tagHeight(t));
    const pg = { ...column, tag, committed: committedOver(tag, t) };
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
        labelTop: pg.tag.y,
      }),
    );
  });
  const weighbridge = box(M, bottom + 4, W - 2 * M, plateBox(t, WEIGH_CHARS, 1).h);
  const points = junction(M, weighbridge.y + weighbridge.h + 4, W - 2 * M, t);
  return {
    orientation: "tall",
    width: W,
    height: points.box.y + points.box.h + M,
    type: t,
    car,
    plates: inOrder(spec, plates),
    links: byId(links),
    junction: points,
    alarm: box(M, M, HEAD_ROOM + 2 * PLATE_PAD, HEAD_H + 8),
    phase: null,
    weighbridge,
    beam: beamOf(manifests, weighbridge),
    key,
  };
}

/** The alarm's plate: the invariant in the names' type, then where and when. */
function alarmHeight(t: YardType): number {
  return t.nameLine + t.line + 10;
}
