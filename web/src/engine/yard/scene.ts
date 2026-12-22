import { Duration, InvariantID, NodeID, Phase, phaseNames, stateNames } from "../../gen/constants.ts";
import { nodeName } from "../model/ids.ts";
import { formatDelta, formatPaise, formatTimeIn, formatTimeNs, timeUnit } from "../model/units.ts";
import { remainingNs, type PaymentModel } from "../payment/model.ts";
import { aspectOf } from "../payment/parts.ts";
import { tripText } from "../payment/trips.ts";
import type { Aspect, Car, CarAt, CarPhase, DeadlineAt, Link, PaymentFrame, PaymentPart, Station, StationAt } from "../payment/types.ts";
import type { PaymentLedgerRow } from "../payment/ledger.ts";
import { upperBound } from "../state/traceIndex.ts";
import { overlaps, type Box } from "../geometry.ts";
import { CAR_CHARS, CAR_LINES, CAR_PAD, COMMITTED, HEAD_H, HEAD_ROOM, HEAD_W, MANIFEST_ROWS, PLATE_PAD, layoutYard, type LinkGeo, type Point, type YardGeometry, type YardType } from "./geometry.ts";

/**
 * What the yard draws at each frame of a payment, worked out once per
 * payment and size: the frames of the payment model placed on the yard's
 * geometry, with every label's text and box. The renderer only draws a
 * scene frame; the layout tests read the same boxes; the text alternative
 * is part of it. Nothing here interprets the trace: it reads PaymentModel.
 */

/** The colour role of a text: plain, secondary, or a signal aspect. */
export type Tone = "text" | "muted" | Aspect;

export type LabelKind = "plate" | "route" | "car" | "signal" | "tag" | "clamp" | "note" | "notice" | "manifest" | "weighbridge" | "alarm" | "phase" | "hidden";

/** A drawn text: its lines, written insetOf(kind) in from the left of its box. */
export interface TextItem {
  readonly kind: LabelKind;
  /** Drawn over the veil of a violation: the alarm, the weighbridge, the banks' manifests, and the open buffer stop's tag. */
  readonly lift: boolean;
  readonly box: Box;
  readonly lines: readonly string[];
  readonly tone: Tone;
  /** The lines (by index) written in the tone's colour rather than the text colour: a manifest's postings that made money under an alarm. */
  readonly marked?: readonly number[];
}

/**
 * Labels drawn on a framed plate of their own, written PLATE_PAD in and down from its edge: a "note" is a deadline's
 * plate with its signal head; a "notice" one too narrow for the head; a "clamp" the label of a buffer stop's clamp.
 */
const FRAMED: ReadonlySet<LabelKind> = new Set<LabelKind>(["plate", "clamp", "note", "notice", "manifest", "weighbridge", "alarm", "phase"]);

/** Labels whose first line is written in the station names' type: a nameplate's name and the alarm's invariant. */
const NAMED: ReadonlySet<LabelKind> = new Set<LabelKind>(["plate", "alarm"]);

/** Inside the chip that counts the labels a frame has no room for: from its outline to its words. */
export const CHIP_PAD = 4;

/** How far in from the left of its box a label is written: past a plate's edge and past a signal head. */
export function insetOf(kind: LabelKind): number {
  if (kind === "hidden") return CHIP_PAD;
  return (FRAMED.has(kind) ? PLATE_PAD : 0) + (kind === "route" || kind === "note" || kind === "alarm" ? HEAD_ROOM : 0);
}

/** How far down from the top of its box a label's first line is written. */
function topOf(kind: LabelKind, type: YardType): number {
  if (kind === "hidden") return 1;
  return framed(kind) ? 4 : kind === "route" || kind === "signal" ? Math.max(0, (HEAD_H - type.line) / 2) : 0;
}

/** Whether a label stands on a framed plate of its own. */
export function framed(kind: LabelKind): boolean {
  return FRAMED.has(kind);
}

/** Where a label's text is drawn, in CSS pixels: the box its lines take in the yard's type. */
export function inkOf(t: TextItem, type: YardType): Box {
  const top = topOf(t.kind, type);
  const named = NAMED.has(t.kind);
  const first = t.lines[0]?.length ?? 0;
  const rest = Math.max(0, ...t.lines.slice(1).map((l) => l.length));
  const adv = t.kind === "route" ? type.routeAdvance : type.advance;
  const w = Math.max(first * (named ? type.nameAdvance : adv), rest * adv);
  const h = (named && t.lines.length > 0 ? type.nameLine - type.line : 0) + t.lines.length * type.line;
  return { x: t.box.x + insetOf(t.kind), y: t.box.y + top, w, h };
}

/** Where line `i` of a label is written, in CSS pixels. */
export function lineInkOf(t: TextItem, i: number, type: YardType): Box {
  const named = NAMED.has(t.kind);
  const adv = t.kind === "route" ? type.routeAdvance : named && i === 0 ? type.nameAdvance : type.advance;
  const y = t.box.y + topOf(t.kind, type) + (named && i > 0 ? type.nameLine - type.line : 0) + i * type.line;
  return { x: t.box.x + insetOf(t.kind), y, w: (t.lines[i]?.length ?? 0) * adv, h: named && i === 0 ? type.nameLine : type.line };
}

/** Where line `i` of a car's words is written: CAR_PAD in from its side, 3 px down (renderer.ts). */
export function carLineInkOf(c: CarItem, i: number, type: YardType): Box {
  return { x: c.box.x + CAR_PAD, y: c.box.y + 3 + i * type.line, w: (c.lines[i]?.length ?? 0) * type.advance, h: type.line };
}

/** Where a signal's state name is written: after its head, on the head's middle line. */
export function signalInkOf(s: SignalItem, type: YardType): Box {
  return { x: s.box.x + HEAD_ROOM, y: s.box.y + (HEAD_H - type.line) / 2, w: s.name.length * type.advance, h: type.line };
}

export interface CarItem {
  readonly car: Car;
  /** Arrived and refused by a tombstone at the buffer stop: drawn turned back and marked. */
  readonly refused: boolean;
  readonly phase: CarPhase;
  readonly box: Box;
  /** The message name, then its outcome or load, then what else is true of it. */
  readonly lines: readonly string[];
  /** The direction of travel on screen, -1, 0, or 1 on each axis. */
  readonly dx: number;
  readonly dy: number;
  /** The car whose delivery broke an invariant. */
  readonly offending: boolean;
}

export interface SignalItem {
  /** Drawn over the veil of a violation: the signal of the station where it happened. */
  readonly lift: boolean;
  readonly box: Box;
  readonly aspect: Aspect;
  /** The state's name, written after the lamp. */
  readonly name: string;
}

export type Clamp = "none" | "open" | "locked";

export interface PlateState {
  readonly down: boolean;
  readonly committing: boolean;
}

export interface LinkState {
  /** The section is lit: a car is on it, or the payment has taken it (a car crossed it to its station). */
  readonly requestLit: boolean;
  readonly replyLit: boolean;
  /** A car is on the section now: it is drawn occupied, apart from the route already taken. */
  readonly requestOn: boolean;
  readonly replyOn: boolean;
  readonly blocked: boolean;
  /** A tombstone turned a car back at the buffer stop. */
  readonly refused: boolean;
  /**
   * The clamp at the down station's buffer stop: clamped and locked while a tombstone stands there, left open
   * where the station answered a cancel without one, else none drawn.
   */
  readonly clamp: Clamp;
  /** The signal head of an armed deadline, on the link's deadline plate, or null. */
  readonly guard: Point | null;
  /** The violation's route: drawn while everything else dims. */
  readonly isolated: boolean;
}

export interface SceneFrame {
  readonly seq: number;
  readonly cars: readonly CarItem[];
  readonly signals: readonly SignalItem[];
  /** Tags, notes, manifests, the weighbridge, the alarm, and the phase. */
  readonly texts: readonly TextItem[];
  /** In the order of the geometry's plates. */
  readonly plates: readonly PlateState[];
  /** In the order of the geometry's links. */
  readonly links: readonly LinkState[];
  /**
   * The switch's points: its state and that state's aspect, the transitions taken (by junction edge), and where each
   * set of points lies (by JunctionGeo.points): the exit the route left by, else its normal exit.
   */
  readonly route: { readonly state: number; readonly aspect: Aspect; readonly lit: readonly boolean[]; readonly blades: readonly number[] };
  /** A violation is shown: everything but the offending car and its route dims. */
  readonly alarm: boolean;
  /** Cars with no free place, and car words with no room on their car: zero in a legible frame. */
  readonly overflow: number;
  /**
   * What the picture leaves out for want of room, as the chip in its corner counts it: the overflow, deadline lines
   * without room on their plate, and the labels the last pass hid rather than write one over another (settle).
   */
  readonly hidden: number;
  /** What can be selected in the frame, each where it is drawn: the stations, then the cars. */
  readonly spots: readonly YardSpot[];
  /**
   * The text alternative: what is on every section, at every station, and on the panel. What the event at the
   * playhead did is its lead (YardScene.lead), since several events can share a frame.
   */
  readonly description: readonly string[];
}

/** A car or a station under the pointer. */
export type YardHit = { readonly kind: "car"; readonly car: Car } | { readonly kind: "station"; readonly node: number };

/** A station or a car of a frame as a control: its box, its accessible name, and what selecting it selects. */
export interface YardSpot {
  /** Unique within a frame and stable across frames: "station-3", "car-12". */
  readonly key: string;
  readonly label: string;
  readonly box: Box;
  readonly hit: YardHit;
}

/** What activating a station's control does (YardStage.selectHit), said in its name. */
const STATION_ACTION = "Selects the station's latest event of the payment and moves the playhead to it.";

function inside(b: Box, x: number, y: number): boolean {
  return x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
}

/** The yard's width and the payment it shows. */
export class YardScene {
  readonly geometry: YardGeometry;
  readonly model: PaymentModel;
  /** Labels that never change: nameplates and the switch's route. */
  readonly fixed: readonly TextItem[];
  private readonly frames: readonly SceneFrame[];
  private readonly seqs: Int32Array;
  private readonly before: SceneFrame;
  /** The story's caption of each event that has one. */
  private readonly told: ReadonlyMap<number, string>;

  constructor(model: PaymentModel, width: number) {
    this.model = model;
    const f = model.facts;
    const banks = f === null ? [] : f.remitter === f.beneficiary ? [f.remitter] : [f.remitter, f.beneficiary];
    const first = model.frames[0];
    this.geometry = layoutYard({
      banks,
      plates: model.stations.map((s, i) => ({ node: s.node, name: s.name, role: s.role, signals: first?.stations[i]?.signals.length ?? 0 })),
      width,
      manifestRows: manifestRows(model, banks, voidedHolds(model)),
    });
    this.fixed = fixedLabels(this.geometry, model.stations);
    const unguarded = cancelsWithoutTombstone(model);
    const cx: Context = { unguarded, taken: sectionsTaken(model), through: throughCars(model, unguarded), voided: voidedHolds(model), fixed: this.fixed };
    this.frames = model.frames.map((fr) => place(this.geometry, model, fr, cx));
    this.told = new Map(model.captions.map((c) => [c.seq, c.text]));
    this.seqs = Int32Array.from(this.frames, (fr) => fr.seq);
    this.before = this.frames[0] ?? place(this.geometry, model, model.frameAt(0), cx);
  }

  /**
   * The first line of the text alternative at event `seq`: the part of the yard the event changes and the story's
   * caption of it, or, for an event that changes nothing here, that the yard still shows an earlier event's picture.
   */
  lead(seq: number): string {
    if (seq < 1) return "";
    const fr = this.at(seq);
    if (fr.seq !== seq) return fr.seq < 1 ? `Event ${String(seq)} does not change the yard.` : `Event ${String(seq)} does not change the yard; it shows the picture after event ${String(fr.seq)}.`;
    const told = this.told.get(seq);
    const part = this.model.frames[this.indexAt(seq)]?.part ?? "none";
    return `Event ${String(seq)} changes the ${YARD_ELEMENTS[part]}.${told === undefined ? "" : ` ${told}`}`;
  }

  /** The scene at event `seq`: the frame of the last event at or before it. Allocates nothing. */
  at(seq: number): SceneFrame {
    return this.frames[this.indexAt(seq)] ?? this.before;
  }

  /** The index in all() of the frame at event `seq`. */
  indexAt(seq: number): number {
    return Math.max(0, upperBound(this.seqs, seq) - 1);
  }

  /** What is drawn at (x, y) in a frame, in CSS pixels: a car over a station's nameplate, or null. */
  hit(frame: SceneFrame, x: number, y: number): YardHit | null {
    for (let i = frame.cars.length - 1; i >= 0; i--) {
      const c = frame.cars[i];
      if (c !== undefined && inside(c.box, x, y)) return { kind: "car", car: c.car };
    }
    const p = this.geometry.plates.find((pg) => inside(pg.box, x, y));
    return p === undefined ? null : { kind: "station", node: p.node };
  }

  /** Every frame, for the layout tests. */
  all(): readonly SceneFrame[] {
    return this.frames;
  }
}

function fixedLabels(g: YardGeometry, stations: readonly Station[]): TextItem[] {
  const out: TextItem[] = [];
  for (const p of g.plates) {
    const s = stations.find((x) => x.node === p.node);
    if (s === undefined) continue;
    out.push({ kind: "plate", box: p.box, lines: [s.name, ...p.role], tone: "text", lift: false });
  }
  for (const n of g.junction.nodes) out.push({ kind: "route", box: n.box, lines: n.lines, tone: "muted", lift: false });
  return out;
}

/**
 * Packs words into lines of at most `chars`, joined by ", ", each word on the first line with room for it, so a short
 * word after a long one still finds room beside an earlier one; returns the lines and how many words found no room.
 */
export function pack(words: readonly string[], chars: number, lines: number): { lines: string[]; left: number } {
  const out: string[] = [];
  let left = 0;
  for (const w of words) {
    const i = out.findIndex((l) => l.length + 2 + w.length <= chars);
    if (i >= 0) out[i] = `${out[i] ?? ""}, ${w}`;
    else if (out.length < lines && w.length <= chars) out.push(w);
    else left++;
  }
  return { lines: out, left };
}

/** The words on a car after its name: outcome or load first, then what else holds. */
function carWords(c: CarAt): string[] {
  const car = c.car;
  const words: string[] = [];
  if (car.outcome !== null) words.push(car.outcome);
  // A duplicate copy leaves its load to the original, so it has room to say what it is and what became of it.
  else if (car.load !== null && !car.duplicate) words.push(`${formatPaise(car.load)} INR`);
  if (car.reason !== null) words.push(car.reason);
  const trip = tripText(car);
  if (trip !== null) words.push(trip);
  if (car.duplicate) words.push("duplicate");
  if (c.phase === "lost") words.push("lost");
  else if (c.phase === "held") words.push(car.reordered ? "reordered" : "delayed");
  if (car.redispatched) words.push("from outbox");
  if (car.notification) words.push("notification");
  if (c.phase === "arrived" && car.ignored) words.push("ignored");
  if (c.phase === "arrived" && car.refused) words.push("refused");
  return words;
}

/** Where along a link a car wants to be, 0 at the up end and 1 at the down end. */
function target(c: CarAt): number {
  const toDown = c.car.kind === "request";
  if (c.phase === "arrived") return toDown ? 1 : 0;
  return 0.5;
}

/**
 * Places a link's cars, each in its own place, in order of where they want
 * to be (a request's older copies further down, a reply's further up); a
 * held car waits in its place and says so.
 */
function placeLink(lg: LinkGeo, cars: readonly CarAt[], out: { car: CarAt; box: Box }[]): number {
  const rest = [...cars].sort((a, b) => target(a) - target(b) || (a.car.kind === "request" ? b.car.send - a.car.send : a.car.send - b.car.send));
  const n = lg.slots.length;
  const k = Math.min(rest.length, n);
  let next = 0;
  for (let i = 0; i < k; i++) {
    const c = rest[i];
    // As near its place as the cars before it allow, leaving a place for each car after it.
    const idx = c === undefined ? next : Math.min(Math.max(Math.round(target(c) * (n - 1)), next), n - (k - i));
    const slot = lg.slots[idx];
    if (c !== undefined && slot !== undefined) out.push({ car: c, box: slot });
    next = idx + 1;
  }
  return rest.length - k;
}

/**
 * The sections the payment has taken by each of its frames: a section is taken once a car has crossed it to its
 * station, and stays lit behind it. By frame index, one bit per section: 2 * link for requests, 2 * link + 1 for replies.
 */
function sectionsTaken(model: PaymentModel): ReadonlyMap<number, number> {
  const out = new Map<number, number>();
  for (const fr of model.frames) {
    let bits = 0;
    for (const c of model.cars) if (!c.lost && c.end <= fr.seq && fr.seq > 0) bits |= 1 << (2 * c.link + (c.kind === "request" ? 0 : 1));
    out.set(fr.seq, bits);
  }
  return out;
}

/**
 * What placing a frame reads besides the frame: the cancels answered without a tombstone, the sections taken, the
 * requests that ran through an open buffer stop, and the holds voided at the payer bank by each frame.
 */
interface Context {
  readonly unguarded: ReadonlyMap<number, number>;
  readonly taken: ReadonlyMap<number, number>;
  readonly through: readonly Car[];
  readonly voided: ReadonlyMap<number, bigint>;
  /** The labels that never change, which every frame's words keep clear of. */
  readonly fixed: readonly TextItem[];
}

/**
 * The requests applied at a station after it answered a cancel CANCELLED without a tombstone: delivered, not refused,
 * to a station whose buffer stop stood open when they arrived. They ran through the clamp's empty place.
 */
function throughCars(model: PaymentModel, unguarded: ReadonlyMap<number, number>): Car[] {
  return model.cars.filter((c) => {
    const open = unguarded.get(c.to);
    return c.kind === "request" && !c.lost && !c.refused && open !== undefined && open <= c.end && model.frameAt(c.end).stations.some((st) => st.station.node === c.to && !st.tombstone);
  });
}

/**
 * The hold the payer bank voided by each frame: a hold the payment's postings made, put back to the payer, so the
 * holds account's change for the payment returned to zero with the payer's. By frame seq; absent while none is.
 */
function voidedHolds(model: PaymentModel): ReadonlyMap<number, bigint> {
  const out = new Map<number, bigint>();
  let held = 0n;
  for (const fr of model.frames) {
    const rows = fr.ledger ?? [];
    const holds = rows.find((r) => r.role === "holds")?.change ?? 0n;
    const payer = rows.find((r) => r.role === "payer")?.change ?? 0n;
    const payable = rows.find((r) => r.role === "payable")?.change ?? 0n;
    if (holds > held) held = holds;
    if (held > 0n && holds === 0n && payer === 0n && payable === 0n) out.set(fr.seq, held);
  }
  return out;
}

/**
 * The event at which each station first stood answered CANCELLED without a tombstone, by node: the text
 * alternative keeps saying so after the late request is applied, when the clamp is gone but the cause is not.
 */
function cancelsWithoutTombstone(model: PaymentModel): ReadonlyMap<number, number> {
  const out = new Map<number, number>();
  for (const fr of model.frames) {
    for (const st of fr.stations) if (st.cancelledWithoutTombstone && !out.has(st.station.node)) out.set(st.station.node, fr.seq);
  }
  return out;
}

function place(g: YardGeometry, model: PaymentModel, fr: PaymentFrame, cx: Context): SceneFrame {
  const v = fr.violation;
  const alarm = v !== null;
  let cars: CarAt[] = [...fr.cars];
  // A request that ran through an open buffer stop into its station stands there, at the clamp's empty place (LinkGeo.stand).
  for (const c of cx.through) if (c.end < fr.seq && !cars.some((x) => x.car === c)) cars.push({ car: c, phase: "arrived" });
  if (v?.car != null && !cars.some((c) => c.car === v.car)) cars.push({ car: v.car, phase: "arrived" });
  if (alarm) cars = cars.filter((c) => c.car === v.car || c.car.link === v.car?.link);
  let overflow = 0;
  const placed: { car: CarAt; box: Box }[] = [];
  for (const lg of g.links) overflow += placeLink(lg, cars.filter((c) => c.car.link === lg.link), placed);
  for (const p of placed) {
    const lg = g.links[p.car.car.link];
    if (lg !== undefined && p.car.phase === "arrived" && cx.through.includes(p.car.car)) p.box = lg.stand;
  }
  const carItems: CarItem[] = placed.map((p) => {
    const words = pack(carWords(p.car), CAR_CHARS, CAR_LINES - 1);
    overflow += words.left;
    const track = g.links[p.car.car.link]?.track ?? [];
    const a = track[0] ?? { x: 0, y: 0 };
    const b = track[track.length - 1] ?? a;
    const sign = p.car.car.kind === "request" ? 1 : -1;
    const vertical = Math.abs(b.y - a.y) > Math.abs(b.x - a.x);
    return {
      car: p.car.car,
      phase: p.car.phase,
      box: p.box,
      lines: [p.car.car.name, ...words.lines],
      dx: vertical ? 0 : sign * Math.sign(b.x - a.x),
      dy: vertical ? sign * Math.sign(b.y - a.y) : 0,
      offending: p.car.car === v?.car,
      refused: p.car.phase === "arrived" && p.car.car.refused,
    };
  });
  const signals: SignalItem[] = [];
  const texts: TextItem[] = [];
  const plates = g.plates.map((pg) => {
    const i = model.stations.findIndex((s) => s.node === pg.node);
    const st = fr.stations[i];
    if (st === undefined) return { down: false, committing: false };
    // Under an alarm the banks stand over the veil: the payer's voided hold and the payee's credit together are the money.
    const bank = pg.node >= NodeID.FirstBank;
    const lift = v?.node === pg.node || (alarm && bank);
    const open = openStop(st, fr.seq, cx.unguarded);
    st.signals.forEach((sig, j) => {
      const b = pg.signals[j];
      if (b !== undefined) signals.push({ box: b, aspect: st.down ? "dark" : sig.aspect, name: sig.name, lift });
    });
    const tag = tagOf(st, open, Math.floor((pg.tag.w - 2 * PLATE_PAD) / g.type.advance));
    // The bug's cause, a cancel answered without a tombstone, stays drawn over an alarm's veil.
    if (tag !== null) texts.push({ kind: tag.clamp ? "clamp" : "tag", box: pg.tag, lines: [tag.text], tone: tag.tone, lift: lift || open });
    // A bank's tag place may hold the clamp's label while the bank commits: the word then stands by its own place.
    if (st.committing && tag !== null && tag.text !== COMMITTED && pg.committed !== null) texts.push({ kind: "tag", box: pg.committed, lines: [COMMITTED], tone: "muted", lift });
    if (pg.manifest !== null) {
      const m = manifestOf(model.facts, fr.ledger, pg.node, cx.voided.get(fr.seq) ?? null);
      // Under an alarm the payer's voided hold and the payee's credit are marked alike: together they are the money made.
      texts.push({ kind: "manifest", box: pg.manifest, lines: [`${nodeName(pg.node)} manifest`, ...m.lines], tone: alarm ? "danger" : "reversed", lift, marked: alarm ? m.marked : m.marked.filter((i) => i === m.voided) });
    }
    return { down: st.down, committing: st.committing };
  });
  const taken = cx.taken.get(fr.seq) ?? 0;
  let noteDropped = 0;
  const links = g.links.map((lg): LinkState => {
    const armedHere = fr.deadlines.filter((da) => da.deadline.link === lg.link);
    const armed = armedHere.length > 0;
    const block = fr.blocked.find((b) => b.link === lg.link);
    const blockNote = block === undefined ? null : block.oneWay ? `partition ${nodeName(block.from)}>${nodeName(block.to)}` : "partitioned";
    const { kind, lines, dropped } = notePlate(lg.note, armedHere, blockNote, fr.timeNs, g.type);
    noteDropped += dropped;
    if (lines.length > 0) texts.push({ kind, box: lg.note, lines, tone: block !== undefined ? "danger" : "caution", lift: false });
    const here = cars.filter((c) => c.car.link === lg.link && c.phase !== "lost");
    const down = fr.stations.find((s) => s.station.node === lg.down);
    // A car standing at its station after running through an open buffer stop has left the section.
    const moving = here.filter((c) => c.phase !== "arrived" || !cx.through.includes(c.car));
    const requestOn = moving.some((c) => c.car.kind === "request");
    const replyOn = moving.some((c) => c.car.kind === "reply");
    return {
      clamp: down === undefined ? "none" : down.tombstone ? "locked" : openStop(down, fr.seq, cx.unguarded) ? "open" : "none",
      requestLit: requestOn || (taken & (1 << (2 * lg.link))) !== 0,
      replyLit: replyOn || (taken & (1 << (2 * lg.link + 1))) !== 0,
      requestOn,
      replyOn,
      blocked: block !== undefined,
      refused: fr.cars.some((c) => c.car.link === lg.link && c.car.refused && c.phase === "arrived"),
      guard: armed && kind === "note" ? { x: lg.note.x + PLATE_PAD + HEAD_W / 2, y: lg.note.y + lg.note.h / 2 } : null,
      isolated: alarm && v.car?.link === lg.link,
    };
  });
  texts.push({
    kind: "weighbridge",
    box: g.weighbridge,
    // Under an alarm another invariant raised, an imbalance is what the violation did, not what caught it.
    lines: [`${consequence(fr) ? "consequence: unbalanced" : `conservation ${fr.conservation}`}, drift ${formatDelta(fr.drift)} INR`],
    tone: fr.conservation === "unbalanced" ? "danger" : "text",
    lift: true,
  });
  if (g.phase !== null) texts.push({ kind: "phase", box: g.phase, lines: ["simulator phase", PHASE_WORDS[fr.phase] ?? "not started"], tone: "muted", lift: false });
  // A tall yard's alarm is its lamp alone; the page's verdict under the yard says what broke.
  const said = g.orientation === "wide" ? [`${v?.name ?? ""} broken`, `at ${nodeName(v?.node ?? 0)}, event ${String(v?.seq ?? 0)}`] : [];
  if (v !== null) texts.push({ kind: "alarm", box: g.alarm, lines: said, tone: "danger", lift: true });
  const lit = g.junction.edges.map((_, i) => fr.route.taken.includes(i));
  // Each set of points lies on the exit the route left by, else on its normal exit.
  const blades = g.junction.points.map((pt) => pt.exits.find((e) => lit[e] === true) ?? pt.exits[0] ?? -1);
  const spots: YardSpot[] = [];
  for (const pg of g.plates) {
    const s = model.station(pg.node);
    if (s === undefined) continue;
    const label = `Station ${s.name}${s.role === "" ? "" : `, ${s.role}`}. ${STATION_ACTION}`;
    spots.push({ key: `station-${String(pg.node)}`, label, box: pg.box, hit: { kind: "station", node: pg.node } });
  }
  for (const c of carItems) {
    const label = `Car ${carText(c)}. Selects this message and moves the playhead to its send, event ${String(c.car.send)}.`;
    spots.push({ key: `car-${String(c.car.id)}`, label, box: c.box, hit: { kind: "car", car: c.car } });
  }
  const settled = settle({ fixed: cx.fixed, cars: carItems, signals, texts }, g.type);
  const hidden = overflow + noteDropped + settled.hidden;
  const drift = `drift ${formatDelta(fr.drift)} INR`;
  const chip = hidden > 0 ? hiddenChip(g, hidden, { ...settled, fixed: cx.fixed }, `${fr.conservation}, ${drift}`) : null;
  const description = describe(model, fr, carItems, cx.unguarded, links);
  if (hidden > 0) description.push(`${hiddenText(hidden)}: no room for them in the picture; the departure board and the step list carry the same content.`);
  return {
    seq: fr.seq,
    cars: settled.cars,
    signals: settled.signals,
    texts: chip === null ? settled.texts : [...settled.texts.map((t) => (t.kind === "weighbridge" ? (chip.weighbridge ?? t) : t)), chip.chip],
    plates,
    links,
    route: { state: fr.route.state, aspect: aspectOf(fr.route.state), lit, blades },
    alarm,
    overflow: overflow + noteDropped,
    hidden,
    spots,
    description,
  };
}

/** What the chip in the yard's corner says: "3 labels hidden". */
export function hiddenText(n: number): string {
  return `${String(n)} ${n === 1 ? "label" : "labels"} hidden`;
}

/** The words of a frame, before and after the last pass (settle). */
export interface Words {
  readonly fixed: readonly TextItem[];
  readonly cars: readonly CarItem[];
  readonly signals: readonly SignalItem[];
  readonly texts: readonly TextItem[];
}

/**
 * Which label gives way where two would be written over each other, highest first. The alarm and the fixed labels
 * (the station names and the points' state names, which the geometry keeps clear of every other label's place) never
 * give way. Then a car's name, a signal's state name, a car's other words, a station's tag or the clamp's label, the
 * weighbridge and the phase, a deadline's plate, and last a manifest. Within a label, a lower line gives way before
 * the lines over it, and a line that gives way takes the lines under it with it, so a manifest loses its last
 * postings first and never a line from its middle.
 */
const GIVES_WAY: Readonly<Record<LabelKind, number>> = {
  alarm: 0,
  plate: 1,
  route: 1,
  car: 2,
  signal: 3,
  tag: 5,
  clamp: 5,
  weighbridge: 6,
  phase: 6,
  note: 7,
  notice: 7,
  manifest: 8,
  hidden: 9,
};
/** A car's words after its name give way after the signals' names and before the tags. */
const CAR_WORDS = 4;
const NEVER = GIVES_WAY.plate;

interface Unit {
  readonly rank: number;
  readonly line: number;
  readonly owner: number;
  readonly ink: Box;
  readonly lift: boolean;
  readonly alarm: boolean;
}

/**
 * The last pass over a frame's words: no text is written over another. Line by line, in the order of GIVES_WAY, each
 * line is kept where its ink overlaps no line kept before it, and hidden where it does; the alarm's plate may stand
 * over what its veil dims. Returns the words left and how many lines were hidden.
 */
export function settle(w: Words, type: YardType): { cars: CarItem[]; signals: SignalItem[]; texts: TextItem[]; hidden: number } {
  const units: Unit[] = [];
  // How many lines of each label are kept: all at first, then those over the first line that gave way.
  const owners: { kept: number }[] = [];
  const own = (lines: number) => owners.push({ kept: lines }) - 1;
  const add = (rank: number, owner: number, line: number, ink: Box, lift: boolean, alarm = false) => units.push({ rank, line, owner, ink, lift, alarm });
  for (const t of w.fixed) {
    const o = own(t.lines.length);
    t.lines.forEach((_, i) => add(NEVER, o, i, lineInkOf(t, i, type), false));
  }
  const texts = w.texts.map((t) => {
    const o = own(t.lines.length);
    t.lines.forEach((_, i) => add(GIVES_WAY[t.kind], o, i, lineInkOf(t, i, type), t.lift, t.kind === "alarm"));
    return o;
  });
  const signals = w.signals.map((s) => {
    const o = own(1);
    if (s.name !== "") add(GIVES_WAY.signal, o, 0, signalInkOf(s, type), s.lift);
    return o;
  });
  // A car stands over the alarm's veil with the route it is on.
  const cars = w.cars.map((c) => {
    const o = own(c.lines.length);
    c.lines.forEach((_, i) => add(i === 0 ? GIVES_WAY.car : CAR_WORDS, o, i, carLineInkOf(c, i, type), true));
    return o;
  });
  const order = units.map((u, i) => ({ u, i })).sort((a, b) => a.u.rank - b.u.rank || a.u.line - b.u.line || a.i - b.i);
  const kept: Unit[] = [];
  let hidden = 0;
  for (const { u } of order) {
    const o = owners[u.owner];
    if (o === undefined) continue;
    // The alarm's plate stands over what its veil dims.
    const clash = (k: Unit) => k.owner !== u.owner && overlaps(k.ink, u.ink) && !((k.alarm && !u.lift) || (u.alarm && !k.lift));
    if (u.rank > NEVER && (u.line >= o.kept || kept.some(clash))) {
      if (u.line < o.kept) {
        hidden += o.kept - u.line;
        o.kept = u.line;
      }
      continue;
    }
    kept.push(u);
  }
  const keep = (o: number) => owners[o]?.kept ?? 0;
  return {
    texts: w.texts.flatMap((t, i) => {
      const n = keep(texts[i] ?? -1);
      if (n === t.lines.length) return [t];
      return n === 0 ? [] : [{ ...t, lines: t.lines.slice(0, n), ...(t.marked === undefined ? {} : { marked: t.marked.filter((m) => m < n) }) }];
    }),
    signals: w.signals.map((s, i) => (keep(signals[i] ?? -1) === 1 || s.name === "" ? s : { ...s, name: "" })),
    cars: w.cars.map((c, i) => (keep(cars[i] ?? -1) === c.lines.length ? c : { ...c, lines: c.lines.slice(0, keep(cars[i] ?? -1)) })),
    hidden,
  };
}

/**
 * The chip that counts what a frame leaves out, in a free corner of the yard: the bottom right, the free end of the
 * weighbridge's row, whose line is at most 46 characters across a yard-wide plate. Where a phone's weighbridge line
 * leaves too little room, "3 hidden"; then the weighbridge's line without its lead word (`short`: "balanced, drift
 * +0.00 INR", returned as `weighbridge`; the text alternative keeps the whole line); then the top left corner where
 * nothing of the frame stands. None where no corner is free: the text alternative still says it.
 */
export function hiddenChip(g: YardGeometry, n: number, words: Words, short: string): { chip: TextItem; weighbridge: TextItem | null } | null {
  const wb = g.weighbridge;
  const h = g.type.line + 2;
  const weigh = words.texts.find((t) => t.kind === "weighbridge");
  const forms = [hiddenText(n), `${String(n)} hidden`];
  const chip = (text: string, x: number, y: number): TextItem => ({ kind: "hidden", box: { x, y, w: chipWidth(text, g.type), h }, lines: [text], tone: "muted", lift: true });
  for (const line of weigh === undefined ? [null] : [weigh, { ...weigh, lines: [short] }]) {
    const ink = line === null ? null : inkOf(line, g.type);
    const free = ink === null ? wb.x : ink.x + ink.w + 2 * g.type.advance;
    for (const text of forms) {
      const x = wb.x + wb.w - PLATE_PAD - chipWidth(text, g.type);
      if (x >= free) return { chip: chip(text, x, wb.y + (wb.h - h) / 2), weighbridge: line === weigh ? null : line };
    }
  }
  const taken = [...words.fixed.map((t) => t.box), ...words.texts.map((t) => t.box), ...words.cars.map((c) => c.box), ...words.signals.map((s) => s.box), ...g.plates.map((p) => p.box), g.key];
  for (const text of forms) {
    const corner = chip(text, g.alarm.x, g.alarm.y + (g.alarm.h - h) / 2);
    if (!taken.some((b) => overlaps(b, corner.box, 2))) return { chip: corner, weighbridge: null };
  }
  return null;
}

/** A chip's width: its words and the room either side of them. */
function chipWidth(text: string, type: YardType): number {
  return Math.ceil(text.length * type.advance) + 2 * CHIP_PAD;
}

/**
 * What a link's deadline plate says: each deadline armed over the link, by name and time left, then a partition that
 * blocks it; and how many lines had no room. A narrow plate breaks a line after a comma ("1.977 s left," then
 * "stale"); one too narrow for a deadline's name beside its signal head leaves the head out (a "notice"), its caution
 * frame still saying a deadline is armed. Two deadlines on one plate, as a payment within one bank arms the reserve
 * and the credit deadline over the same section, take a line each (sharedNote): "reserve 1.977 s left".
 */
export function notePlate(note: Box, armed: readonly DeadlineAt[], block: string | null, nowNs: number, type: YardType): { kind: "note" | "notice"; lines: string[]; dropped: number } {
  const headed = Math.floor((note.w - PLATE_PAD - HEAD_ROOM - PLATE_PAD) / type.advance);
  const plain = Math.floor((note.w - 2 * PLATE_PAD) / type.advance);
  const shared = armed.length > 1;
  const notesIn = (chars: number) => [...(shared ? armed.map((da) => sharedNote(da, nowNs, chars)) : armed.flatMap((da) => [da.deadline.name, deadlineNote(da, nowNs)])), ...(block === null ? [] : [block])];
  // Each line that names a deadline fits beside the signal head.
  const named = (l: string, i: number) => (shared ? i >= armed.length : i % 2 === 1) || l.length <= headed;
  const kind = notesIn(headed).every(named) ? "note" : "notice";
  const chars = kind === "note" ? headed : plain;
  const room = Math.floor((note.h - 8) / type.line);
  const wrapped = notesIn(chars).flatMap((l) => (l.length <= chars ? [l] : pack(l.split(", "), chars, room).lines));
  const lines = wrapped.slice(0, room);
  return { kind, lines, dropped: wrapped.length - lines.length };
}

/** The most lines any bank's manifest lists in any frame of the payment, so a manifest is no taller than it needs. */
function manifestRows(model: PaymentModel, banks: readonly number[], voided: ReadonlyMap<number, bigint>): number {
  let most = 1;
  for (const fr of model.frames) for (const b of banks) most = Math.max(most, manifestOf(model.facts, fr.ledger, b, voided.get(fr.seq) ?? null).lines.length);
  return most;
}

/**
 * A bank's manifest after a frame: its accounts' changes for the payment, and at the payer bank, once a hold has been
 * voided, the void as a posting of its own. `marked` names the lines that moved money to the payee or back to the
 * payer: drawn in the alarm's colour under an alarm, since together they show the money a violation made; `voided`
 * is the void's line, drawn in the reversed colour without an alarm, or -1.
 */
export function manifestOf(facts: BankFacts | null, ledger: readonly PaymentLedgerRow[] | null, node: number, voided: bigint | null): { lines: string[]; marked: number[]; voided: number } {
  const rows = (ledger ?? []).filter((r) => accountBankOf(r, facts) === node);
  if (rows.length === 0) return { lines: ["no postings yet"], marked: [], voided: -1 };
  const lines = rows.map(manifestLine);
  // Line indices count the plate's title as line 0.
  const marked = rows.flatMap((r, i) => (r.role === "payee" && r.change > 0n ? [i + 1] : []));
  const payer = facts?.remitter === node;
  if (!payer || voided === null) return { lines, marked, voided: -1 };
  const line = `hold voided ${formatPaise(voided)}`;
  // A bank paying itself lists all five roles; with no room for a sixth line, the void stands in the place of the
  // holds account's line, which it brought back to zero.
  const holds = rows.findIndex((r) => r.role === "holds");
  if (lines.length >= MANIFEST_ROWS && holds >= 0) {
    lines[holds] = line;
    return { lines, marked: [...marked, holds + 1], voided: holds + 1 };
  }
  lines.push(line);
  return { lines, marked: [...marked, lines.length], voided: lines.length };
}

/** The banks of a payment: its payer's and its payee's, the same bank for a payment within one. */
export interface BankFacts {
  readonly remitter: number;
  readonly beneficiary: number;
}

function accountBankOf(r: PaymentLedgerRow, f: BankFacts | null): number {
  if (f === null) return -1;
  return r.role === "receivable" || r.role === "payee" ? f.beneficiary : f.remitter;
}

/** The width of a manifest's role column: "receivable". */
const MANIFEST_ROLE = 10;

function manifestLine(r: PaymentLedgerRow): string {
  return `${r.role.padEnd(MANIFEST_ROLE)} ${formatDelta(r.change)}`;
}

/**
 * Whether a station's buffer stop stands open: it answered a cancel CANCELLED without a tombstone, and none stands
 * since. It stays open after a late request rolls through it, so the alarm that follows still shows its cause.
 */
function openStop(st: StationAt, seq: number, unguarded: ReadonlyMap<number, number>): boolean {
  const answered = unguarded.get(st.station.node);
  return !st.tombstone && answered !== undefined && answered <= seq;
}

/** The label of a clamp put on at a buffer stop, and of its empty place. */
export const CLAMP_ON = "clamp on: tombstone";
export const NO_CLAMP = "no clamp: no tombstone";

/** The clamp's labels where a phone's tag has room for fewer words; the text alternative and the key say the rest. */
export const CLAMP_ON_SHORT = "clamp on";
export const NO_CLAMP_SHORT = "no clamp";

/**
 * A station's tag, in at most `chars` characters where a shorter form exists; at a bank, the clamp's label at its
 * buffer stop (`clamp`), drawn on a plate joined to the clamp.
 */
function tagOf(st: StationAt, open: boolean, chars: number): { text: string; tone: Tone; clamp: boolean } | null {
  const fit = (long: string, short: string) => (long.length <= chars ? long : short);
  if (st.down) return { text: "DOWN", tone: "danger", clamp: false };
  if (st.restarted) return { text: "restarted", tone: "caution", clamp: false };
  if (st.clockJumpNs !== 0) {
    const jump = `${st.clockJumpNs > 0 ? "+" : ""}${formatTimeNs(st.clockJumpNs)}`;
    return { text: fit(`clock ${jump}`, jump), tone: "caution", clamp: false };
  }
  if (st.tombstone) return { text: fit(CLAMP_ON, CLAMP_ON_SHORT), tone: "reversed", clamp: true };
  if (open) return { text: fit(NO_CLAMP, NO_CLAMP_SHORT), tone: "danger", clamp: true };
  if (st.committing) return { text: COMMITTED, tone: "muted", clamp: false };
  return null;
}

/**
 * The simulator's phases as the phase plate says them: the trace's name of each, and what it allows, in the How it
 * works view's words, so the fault phase of a calm run does not read as a fault.
 */
const PHASE_WORDS: Readonly<Record<number, string>> = {
  [Phase.PhaseFault]: `${phaseNames[Phase.PhaseFault] ?? ""}: faults allowed`,
  [Phase.PhaseHeal]: `${phaseNames[Phase.PhaseHeal] ?? ""}: network heals`,
  [Phase.PhaseQuiesce]: `${phaseNames[Phase.PhaseQuiesce] ?? ""}: payments settle`,
  [Phase.PhaseAudit]: `${phaseNames[Phase.PhaseAudit] ?? ""}: final checks`,
};

/** A car as the text alternative says it: what it carries, what it is, and where it is drawn. */
export function carText(c: CarItem): string {
  const words = [c.car.label];
  if (c.car.load !== null) words.push(`carrying ${formatPaise(c.car.load)} INR`);
  if (c.car.reason !== null) words.push(`reason ${c.car.reason}`);
  const trip = tripText(c.car);
  if (trip !== null) words.push(trip);
  if (c.car.duplicate) words.push("duplicate");
  if (c.car.redispatched) words.push("re-sent from the outbox after a restart");
  if (c.car.notification) words.push("unsolicited notification");
  const waiting = c.car.reordered ? "reordered: later cars pass it" : "delayed";
  const where: Record<CarPhase, string> = {
    running: `on its way to ${nodeName(c.car.to)}`,
    held: `${waiting}, on its way to ${nodeName(c.car.to)}`,
    arrived: `arrived at ${nodeName(c.car.to)}${c.car.ignored ? ", ignored" : ""}${c.car.refused ? ", refused by a tombstone" : ""}`,
    lost: "lost",
  };
  words.push(where[c.phase]);
  if (c.offending) words.push("its delivery broke the invariant");
  return words.join(", ");
}

/**
 * The element of the yard that shows each part of the picture an event
 * changes. Every event kind has a part (EVENT_PARTS), so every kind has an
 * element; the text alternative names it first.
 */
export const YARD_ELEMENTS: Readonly<Record<PaymentPart, string>> = {
  none: "nothing",
  signal: "signals and the points",
  ledger: "manifests and the weighbridge",
  fence: "cars: a car that reached its station is ignored there",
  car: "cars on the sections",
  timer: "deadline signals",
  power: "station plates: a station loses or regains power",
  block: "sections: a partition closes or opens them",
  clock: "station tags: a clock jumps",
  phase: "phase board",
  alarm: "alarm: the yard stops",
  end: "nothing: the run ends",
  prune: "station records: a settled record is cleared after the retention window",
};

/** The text alternative of a frame: every section, every station, and the panel. */
function describe(model: PaymentModel, fr: PaymentFrame, cars: readonly CarItem[], unguarded: ReadonlyMap<number, number>, links: readonly LinkState[]): string[] {
  const out: string[] = [];
  const name = (node: number) => model.station(node)?.name ?? nodeName(node);
  for (const l of model.links) {
    for (const [from, to] of sections(l)) {
      const here = cars.filter((c) => c.car.from === from && c.car.to === to);
      const blocked = fr.blocked.some((b) => b.link === l.id && (!b.oneWay || (b.from === from && b.to === to)));
      const s = links[l.id];
      const lit = from === l.up ? s?.requestLit : s?.replyLit;
      const what = here.length === 0 ? (lit === true ? "empty, lit behind the payment" : "empty") : here.map(carText).join("; ");
      out.push(`${name(from)} to ${name(to)}: ${what}${blocked ? "; partitioned" : ""}.`);
    }
  }
  // The switch's points: the states of its route so far, the last one's signal lit.
  const route = [fr.route.transitions[0]?.from ?? fr.route.state, ...fr.route.transitions.map((r) => r.to)].filter((x) => x !== 0);
  out.push(`Points of the switch: ${route.length === 0 ? "no state yet" : `route ${route.map((x) => stateNames[x] ?? "").join(", ")}, signal lit at the last`}.`);
  fr.stations.forEach((st) => {
    const cancelled = unguarded.get(st.station.node);
    const sig = st.signals.map((s) => s.name).join(" and ");
    const role = st.station.role === "" ? "" : ` (${st.station.role})`;
    const flags = [
      st.down ? "down" : "",
      st.restarted ? "restarted" : "",
      st.committing ? "commit lock closed" : "",
      st.tombstone ? "tombstone, buffer stop locked" : "",
      st.cancelledWithoutTombstone ? "answered CANCELLED, buffer stop open, no tombstone" : "",
      !st.cancelledWithoutTombstone && !st.tombstone && cancelled !== undefined && cancelled <= fr.seq
        ? `answered CANCELLED at event ${String(cancelled)} without a tombstone, buffer stop still open`
        : "",
    ].filter((x) => x !== "");
    out.push(`${st.station.name}${role}: ${sig === "" ? "no state" : sig}${flags.length > 0 ? `, ${flags.join(", ")}` : ""}.`);
  });
  for (const da of fr.deadlines) {
    const dl = da.deadline;
    out.push(`${dl.name} of ${name(dl.node)}: ${deadlineNote(da, fr.timeNs)}.`);
  }
  out.push(`Simulator phase: ${PHASE_WORDS[fr.phase] ?? "not started"}.`);
  if (fr.ledger !== null) out.push(`Ledger: ${fr.ledger.map((r) => `${r.role} ${formatDelta(r.change)} INR`).join(", ")}.`);
  const caught = fr.violation === null ? "" : `: a consequence of the ${fr.violation.name} violation, which the alarm names`;
  out.push(`Conservation ${fr.conservation}, drift ${formatDelta(fr.drift)} INR${consequence(fr) ? caught : ""}.`);
  if (fr.violation !== null) out.push(`Alarm: ${fr.violation.name} broken at ${name(fr.violation.node)}; the yard is stopped.`);
  return out;
}

/** Whether money is not conserved under an alarm that another invariant than conservation (I7) raised. */
function consequence(fr: PaymentFrame): boolean {
  return fr.violation !== null && fr.violation.invariant !== InvariantID.InvI7 && fr.conservation === "unbalanced";
}

/**
 * What a deadline's note says, drawn and in the text alternative alike: "fires now", "fires, stale", or the time left,
 * with ", stale" once its station has moved on and will ignore it.
 */
function deadlineNote(da: DeadlineAt, nowNs: number): string {
  if (!da.fired) return `${formatTimeNs(remainingNs(da.deadline, nowNs))} left${da.stale ? ", stale" : ""}`;
  return da.deadline.stale ? "fires, stale" : "fires now";
}

/**
 * A deadline's note on one line of at most `chars`, for a plate it shares with another deadline: its name without
 * "deadline", then the note, shortened as far as the line needs ("reserve 1.977 s left, stale", "reserve 1.977 s,
 * stale", "reserve stale"); the text alternative keeps the whole note.
 */
export function sharedNote(da: DeadlineAt, nowNs: number, chars: number): string {
  const who = da.deadline.name.replace(/ deadline$/, "");
  const left = remainingNs(da.deadline, nowNs);
  const time = formatTimeNs(left);
  const unit = timeUnit(left);
  const tenth = formatTimeIn(left, unit, unit.ns >= Duration.Millisecond ? 1 : 0);
  const forms = da.fired
    ? [`${who} ${deadlineNote(da, nowNs)}`, `${who} fires`]
    : da.stale
      ? [`${who} ${time} left, stale`, `${who} ${time}, stale`, `${who} ${tenth}, stale`, `${who} stale`]
      : [`${who} ${time} left`, `${who} ${time}`, `${who} ${tenth}`];
  return forms.find((f) => f.length <= chars) ?? forms[forms.length - 1] ?? who;
}

function sections(l: Link): [number, number][] {
  return [
    [l.up, l.down],
    [l.down, l.up],
  ];
}

