import { NodeID, stateNames } from "../../gen/constants.ts";
import type { Aspect, CarPhase } from "../payment/types.ts";
import type { Box } from "../geometry.ts";
import type { CarItem, LabelKind, LinkState, YardScene } from "../yard/scene.ts";
import { nodeName } from "./ids.ts";

/**
 * The yard as its own legend: every element the yard draws at a frame,
 * where it is, and what it is in the protocol's terms. The How it works
 * view lays a control over each spot of the real renderer's drawing; the
 * words are written once, here.
 */

/** The parts of the yard the legend explains, in the order the glossary lists them. */
export const YARD_ELEMENTS = [
  "station",
  "signal",
  "tag",
  "lock",
  "section",
  "car",
  "guard",
  "note",
  "buffer",
  "points",
  "manifest",
  "weighbridge",
  "phase",
  "alarm",
  "hidden",
] as const;
export type YardElement = (typeof YARD_ELEMENTS)[number];

/** Each element's name and what it shows, in the protocol's terms (docs/PROTOCOL.md). */
export const ELEMENT_TEXT: Readonly<Record<YardElement, { readonly name: string; readonly text: string }>> = {
  station: {
    name: "Station",
    text: "An actor: the client, the payer PSP, the switch, or a bank. Each is a single-threaded state machine that handles one message or timer at a time; its nameplate gives its node and its part in the payment.",
  },
  signal: {
    name: "Signal",
    text: "The payment's state at that actor, shown by the lamp in its signal head and named beside it: clear (green) a settled success, caution (amber) in progress, danger (red) failed, reversed (blue) money put back or a tombstone, unlit no record. The switch shows its state by the lit signal on its points instead.",
  },
  tag: {
    name: "Station tag",
    text: "What is true of the actor now: DOWN after a crash, restarted after Recover re-sent its outbox, a clock jump, or committed. At a bank the same place labels the clamp at its buffer stop; a bank that commits while it does says committed by its commit lock, just above its plate or above the clamp's label.",
  },
  lock: {
    name: "Commit lock",
    text: "Closed while the actor's step is committed: state, postings, and the outbox entry are written in one atomic update, and no message leaves before that commit (effects after commit). It is drawn in caution amber because the step is in progress until the commit lands.",
  },
  section: {
    name: "Sections",
    text: "Two tracks join each pair of actors that talk: requests run along one, away from the client, and replies along the other, each with an arrowhead the way its messages go. A track is occupied (wider, amber) while a message copy is on it and stays lit (white) once one has crossed it, so the route the payment has taken shows behind the message on its way; a gap marks each end of a section, and a red cross means a partition blocks it.",
  },
  car: {
    name: "Car",
    text: "One copy of a message on the network: its name, then its result or the amount it moves. Retries (trip 2, 3), duplicates, and lost copies (dashed edge) are cars of their own, because the network can lose, copy, delay, and reorder any message.",
  },
  guard: {
    name: "Deadline signal",
    text: "The lit head on a section's deadline plate: a deadline is armed over that section, by the local clock of the actor that armed it. When the reserve deadline fires the switch voids the reservation; when the credit deadline fires it cancels the credit. Deadlines affect liveness only.",
  },
  note: {
    name: "Section note",
    text: "The plate beside a section with the time an armed deadline has left, or a partition and its direction.",
  },
  buffer: {
    name: "Buffer stop clamp",
    text: "Where a late request meets the cancel or void that came first, at a bank's end of a section. The clamp goes on, solid with a lock (\"clamp on: tombstone\"), while the bank holds a tombstone: the late DebitReserve or Credit is answered TOMBSTONED, turned back here, and moves no money. Its place stays empty, dashed with an open lock (\"no clamp: no tombstone\"), where the bank cancelled without one, so a late request runs through into the bank.",
  },
  points: {
    name: "Points",
    text: "The switch's state machine for this payment, drawn as points on the plate titled \"switch points: txn state\": the main line from INITIATED to COMPLETED, sidings to FAILED and REVERSED. The route this payment has taken is lit, the points are thrown to the exit it left each state by, and the signal of the current state is lit in its aspect.",
  },
  manifest: {
    name: "Manifest",
    text: "The bank's postings for this payment: reserve moves the payer's money to holds, commit moves it to settlement payable, void puts it back (listed as \"hold voided\"), and credit pays the payee from settlement receivable.",
  },
  weighbridge: {
    name: "Weighbridge",
    text: "Money conservation across every bank after the event, on the plate both banks' manifests stand on. Every posting moves an amount between two accounts of one bank, so the total never changes; drift is how far it is off.",
  },
  phase: {
    name: "Simulator phase",
    text: "The run's phase in the simulator, not a state of the payment: faults are allowed (drawn from the seed) only in the fault phase, then the network heals, every payment settles, and the audit makes its final checks.",
  },
  hidden: {
    name: "N labels hidden",
    text: "No room for them here without writing over other words: the yard leaves out its lower-priority labels and counts them in this chip, in a free corner; widen the window, or see the departure board.",
  },
  alarm: {
    name: "Alarm",
    text: "An invariant broke after this event. The panel's frame and the alarm lamp turn red, the alarm plate names the invariant (on a phone the verdict under the yard does), and the yard dims all but the message whose delivery broke it, its section, the banks with their manifests, and the weighbridge; the recorder walks the causal chain back from here.",
  },
};

/** One element the yard draws at a frame: what it is, its words, and where a pointer or a tap finds it. */
export interface LegendSpot {
  /** Unique within a frame, stable across widths. */
  readonly key: string;
  readonly element: YardElement;
  /** "Station: switch". */
  readonly title: string;
  /** What is true of this one element at the frame, or "" when the element's text says it all. */
  readonly detail: string;
  /** Where it is, in the yard's CSS pixels, at least MIN_HIT on each side. */
  readonly box: Box;
  /** Stacking: a car over the section it runs on, and both over the panel's boards. */
  readonly layer: number;
}

/** The smallest side of a spot, so a lamp or a lock can be pointed at and tapped. */
export const MIN_HIT = 20;

const LAYER: Readonly<Record<YardElement, number>> = {
  section: 0,
  points: 0,
  station: 1,
  manifest: 1,
  weighbridge: 1,
  phase: 1,
  note: 1,
  tag: 2,
  signal: 2,
  lock: 3,
  guard: 3,
  buffer: 3,
  alarm: 3,
  hidden: 3,
  car: 4,
};

/** The element of each label of a scene frame; nameplates, routes, cars, and signals have spots of their own. */
const TEXT_ELEMENT: Readonly<Record<LabelKind, YardElement | null>> = {
  plate: null,
  route: null,
  car: null,
  signal: null,
  tag: "tag",
  clamp: "tag",
  note: "note",
  notice: "note",
  manifest: "manifest",
  weighbridge: "weighbridge",
  alarm: "alarm",
  phase: "phase",
  hidden: "hidden",
};

const STATION_ROLE: Readonly<Record<number, string>> = {
  [NodeID.NodeClient]: "The workload: it pays through the PSP with ClientPay and an idempotency key, then asks with ClientStatus. Not a protocol actor.",
  [NodeID.NodePSP]: "The payer PSP: it accepts the client's payment under its idempotency key, sends Pay to the switch, and polls with Status until the status is terminal.",
  [NodeID.NodeSwitch]: "The switch: it owns the payment's state machine and writes each state change together with its next request (the transactional outbox).",
};
const BANK_ROLE = "A bank: the payer bank reserves, commits, or voids the debit, and the payee bank credits the payee. A duplicate request gets the reply it first got.";

const ASPECT_TEXT: Readonly<Record<Aspect, string>> = {
  clear: "Clear: settled successfully here.",
  caution: "Caution: in progress here.",
  danger: "Danger: failed here.",
  reversed: "Reversed: the money was put back, or a tombstone stands.",
  dark: "Unlit: no record of the payment here, or the station is down.",
};

const PHASE_TEXT: Readonly<Record<CarPhase, string>> = {
  running: "On its way.",
  held: "Reordered or delayed by the network: it waits in its place, outlined, while messages sent after it may go first.",
  arrived: "Delivered.",
  lost: "Lost by the network: it never arrives, and the sender's retry is a new car.",
};

/** A box grown to at least MIN_HIT on each side, about its centre. */
function hit(b: Box): Box {
  const w = Math.max(b.w, MIN_HIT);
  const h = Math.max(b.h, MIN_HIT);
  return { x: b.x - (w - b.w) / 2, y: b.y - (h - b.h) / 2, w, h };
}

/**
 * A box grown to at least MIN_HIT on each side away from the station a
 * track runs into (unit direction ux, uy): its edge nearest the station
 * stays put, so the ring a chosen spot shows keeps off the nameplate.
 */
function hitBehind(b: Box, ux: number, uy: number): Box {
  const w = Math.max(b.w, MIN_HIT);
  const h = Math.max(b.h, MIN_HIT);
  const along = (from: number, side: number, grown: number, u: number) => (u > 0 ? from + side - grown : u < 0 ? from : from - (grown - side) / 2);
  return { x: along(b.x, b.w, w, ux), y: along(b.y, b.h, h, uy), w, h };
}

function around(p: { readonly x: number; readonly y: number }): Box {
  return hit({ x: p.x, y: p.y, w: 0, h: 0 });
}

/** The box around a section's two tracks. */
function bounds(points: readonly { readonly x: number; readonly y: number }[]): Box {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return hit({ x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y });
}

function sectionDetail(s: LinkState | undefined, cars: readonly CarItem[]): string {
  if (s === undefined) return "";
  const words: string[] = [];
  const requestOn = cars.some((c) => c.car.kind === "request");
  const replyOn = cars.some((c) => c.car.kind === "reply");
  if (requestOn) words.push("a request is on its way");
  if (replyOn) words.push("a reply is on its way");
  if ((s.requestLit && !requestOn) || (s.replyLit && !replyOn)) words.push("lit behind a message that has crossed it");
  if (s.blocked) words.push("a partition blocks it");
  if (s.refused) words.push("a tombstone turned a request back");
  if (words.length === 0) return "Nothing is on it.";
  const text = words.join("; ");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

function bufferDetail(s: LinkState, bank: string): string {
  const words: string[] = [];
  if (s.clamp === "locked") words.push(`Locked: ${bank} holds a tombstone, so a late request is refused.`);
  if (s.clamp === "open") words.push(`Open: ${bank} answered a cancel CANCELLED without a tombstone, so a late request is not refused.`);
  if (s.refused) words.push("A tombstone turned a request back here.");
  return words.join(" ");
}

function carDetail(c: CarItem, name: (node: number) => string): string {
  const car = c.car;
  const words = [`A ${car.kind} from ${name(car.from)} to ${name(car.to)}.`, PHASE_TEXT[c.phase]];
  if (car.notification) words.push("The switch's terminal notification: it answers no request and nothing answers it.");
  if (car.trip > 1) words.push(`A retry: trip ${String(car.trip)} of the same message id.`);
  if (car.duplicate) words.push("A copy the network made of a send.");
  if (c.phase === "arrived" && car.ignored) words.push("Ignored on arrival: at its station, or a duplicate.");
  if (car.refused) words.push("Refused by a tombstone.");
  if (c.offending) words.push("Its delivery broke the invariant.");
  return words.join(" ");
}

/**
 * Every element the yard draws at event `seq`, in reading order (top to
 * bottom, then left to right), the order a keyboard reaches them in.
 */
export function legendSpots(scene: YardScene, seq: number): LegendSpot[] {
  const g = scene.geometry;
  const f = scene.at(seq);
  const name = (node: number) => scene.model.station(node)?.name ?? nodeName(node);
  const out: LegendSpot[] = [];
  const add = (element: YardElement, key: string, title: string, detail: string, box: Box) => {
    out.push({ key, element, title, detail, box: hit(box), layer: LAYER[element] });
  };
  g.links.forEach((lg, i) => {
    const between = `${name(lg.up)} and ${name(lg.down)}`;
    const s = f.links[i];
    add("section", `section-${String(i)}`, `Sections between ${between}`, sectionDetail(s, f.cars.filter((c) => c.car.link === lg.link && c.phase !== "lost")), bounds([...lg.request, ...lg.reply]));
    if (s?.guard != null) add("guard", `guard-${String(i)}`, `Deadline signal between ${between}`, "", around(s.guard));
    if (s !== undefined && (s.refused || s.clamp !== "none")) {
      add("buffer", `buffer-${String(i)}`, `Buffer stop at ${name(lg.down)}`, bufferDetail(s, name(lg.down)), hitBehind(lg.clamp.box, lg.clamp.ux, lg.clamp.uy));
    }
  });
  add("points", "points", "Points", `Current state ${stateNames[f.route.state] ?? "none"}.`, g.junction.box);
  g.plates.forEach((pg, i) => {
    const st = scene.model.station(pg.node);
    const title = st === undefined ? nodeName(pg.node) : st.role === "" ? st.name : `${st.name}, ${st.role}`;
    add("station", `station-${String(pg.node)}`, `Station: ${title}`, STATION_ROLE[pg.node] ?? BANK_ROLE, pg.box);
    if (f.plates[i]?.committing === true) add("lock", `lock-${String(pg.node)}`, `Commit lock of ${name(pg.node)}`, "", around(pg.lock));
  });
  f.signals.forEach((s, i) => {
    add("signal", `signal-${String(i)}`, `Signal: ${s.name}`, ASPECT_TEXT[s.aspect], s.box);
  });
  f.texts.forEach((t, i) => {
    const element = TEXT_ELEMENT[t.kind];
    if (element !== null) add(element, `${element}-${String(i)}`, `${ELEMENT_TEXT[element].name}: ${t.lines.join(", ")}`, "", t.box);
  });
  for (const c of f.cars) add("car", `car-${String(c.car.id)}`, `Car: ${c.car.label}`, carDetail(c, name), c.box);
  return out.sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
}

/** The elements a frame shows, for picking the frame that explains the most. */
export function elementsAt(scene: YardScene, seq: number): Set<YardElement> {
  return new Set(legendSpots(scene, seq).map((s) => s.element));
}
