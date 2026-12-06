import { SwitchState } from "../../gen/constants.ts";
import { diagramEdges, diagramNodes } from "./stateDiagram.ts";

/**
 * Two drawings of the switch state machine for How it works, both in CSS
 * pixels so the SVG is drawn at its natural size and the text keeps its
 * font size: a wide one from the grid in stateDiagram.ts, and a narrow one
 * for phones that stacks the states over three columns. Both mark each
 * transition with its number in a circle, the number of its line in the key
 * under the drawing; the wide drawing also writes the label after the
 * number, while the narrow one has no room for labels beside the lines and
 * leaves them to the key. Every number and label sits beside its line, clear
 * of every line, state, and other label. A picture of docs/PROTOCOL.md
 * section 4; nothing decides anything from it.
 */

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Rect {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

export interface LaidNode {
  readonly state: number;
  /** Centre. */
  readonly x: number;
  readonly y: number;
}

export interface LaidEdge {
  readonly from: number;
  readonly to: number;
  readonly label: string;
  /** The transition's number, from 1 in diagramEdges order. */
  readonly n: number;
  /** The label drawn after the number, or null in a numbered drawing, where only the key names the transition. */
  readonly text: string | null;
  /** Where the arrow leaves the source box and meets the target box. */
  readonly p: Point;
  readonly q: Point;
  /** The centre and box of what is drawn beside the line: the number, and the label after it. */
  readonly at: Point;
  readonly box: Rect;
  /** The centre of the number's circle, and of the label when there is one. */
  readonly number: Point;
  readonly labelAt: Point | null;
}

export interface StateLayout {
  readonly variant: "wide" | "narrow";
  readonly width: number;
  readonly height: number;
  readonly nodeW: number;
  readonly nodeH: number;
  /** Font sizes in px: state names and transition labels (both monospace). */
  readonly nodeFont: number;
  readonly labelFont: number;
  /** Each transition is drawn with its number only, named in the key under the drawing; otherwise with its number and label. */
  readonly numbered: boolean;
  readonly nodes: readonly LaidNode[];
  readonly edges: readonly LaidEdge[];
}

/** JetBrains Mono advances 0.6 em per character. */
const MONO_ADVANCE = 0.6;
const LABEL_PAD = 6;
/** Clear space, in px, between a label and any line, state, or other label. */
export const LABEL_GAP = 3;

interface Spec {
  readonly variant: "wide" | "narrow";
  readonly width: number;
  readonly nodeW: number;
  readonly nodeH: number;
  readonly nodeFont: number;
  readonly labelFont: number;
  readonly numbered: boolean;
  readonly centres: ReadonlyMap<number, Point>;
}

const WIDE = { pad: 16, col: 300, row: 140, nodeW: 158, nodeH: 40 } as const;

function wideSpec(): Spec {
  const centres = new Map<number, Point>();
  for (const n of diagramNodes) {
    centres.set(n.state, { x: WIDE.pad + n.col * WIDE.col + WIDE.nodeW / 2, y: WIDE.pad + n.row * WIDE.row + WIDE.nodeH / 2 });
  }
  const cols = Math.max(...diagramNodes.map((n) => n.col)) + 1;
  return { variant: "wide", width: WIDE.pad * 2 + (cols - 1) * WIDE.col + WIDE.nodeW, nodeW: WIDE.nodeW, nodeH: WIDE.nodeH, nodeFont: 13, labelFont: 12, numbered: false, centres };
}

/**
 * The narrow drawing, as [state, row, column] with columns left, centre, and
 * right: a row holds one state in the centre, or one at each side. Found by
 * searching the placements for the fewest crossings; stateLayout.test.ts
 * checks the result.
 */
const NARROW_CELLS: readonly (readonly [number, number, 0 | 1 | 2])[] = [
  [SwitchState.SwitchInitiated, 0, 0],
  [SwitchState.SwitchFailed, 1, 2],
  [SwitchState.SwitchDebitReserved, 2, 1],
  [SwitchState.SwitchCreditUncertain, 3, 2],
  [SwitchState.SwitchReversalPending, 4, 0],
  [SwitchState.SwitchCreditPosted, 5, 1],
  [SwitchState.SwitchReversed, 6, 0],
  [SwitchState.SwitchCompleted, 6, 2],
];
const NARROW = { width: 300, edge: 4, row: 88, nodeW: 128, nodeH: 32 } as const;

function narrowSpec(): Spec {
  const xs = [NARROW.edge + NARROW.nodeW / 2, NARROW.width / 2, NARROW.width - NARROW.edge - NARROW.nodeW / 2];
  const centres = new Map<number, Point>();
  for (const [state, row, col] of NARROW_CELLS) {
    centres.set(state, { x: xs[col] ?? 0, y: NARROW.edge + NARROW.nodeH / 2 + row * NARROW.row });
  }
  return { variant: "narrow", width: NARROW.width, nodeW: NARROW.nodeW, nodeH: NARROW.nodeH, nodeFont: 12, labelFont: 11, numbered: true, centres };
}

/** The narrowest container, in px, that the wide drawing is shown in (scaled down below its natural width). */
export const WIDE_MIN_WIDTH = 860;

/** Where the segment from a's centre towards b leaves a box of w by h centred on a. */
export function boxEdge(a: Point, b: Point, w: number, h: number): Point {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const sx = dx === 0 ? Infinity : w / 2 / Math.abs(dx);
  const sy = dy === 0 ? Infinity : h / 2 / Math.abs(dy);
  const s = Math.min(sx, sy);
  return { x: a.x + dx * s, y: a.y + dy * s };
}

export function overlaps(a: Rect, b: Rect): boolean {
  return a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2;
}

/** A rectangle grown by m px on every side. */
export function grow(r: Rect, m: number): Rect {
  return { x1: r.x1 - m, y1: r.y1 - m, x2: r.x2 + m, y2: r.y2 + m };
}

/** Whether the segment p-q passes through the rectangle (Liang-Barsky clipping). */
export function segmentHitsRect(p: Point, q: Point, r: Rect): boolean {
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  let lo = 0;
  let hi = 1;
  const clips: readonly (readonly [number, number])[] = [
    [-dx, p.x - r.x1],
    [dx, r.x2 - p.x],
    [-dy, p.y - r.y1],
    [dy, r.y2 - p.y],
  ];
  for (const [den, num] of clips) {
    if (den === 0) {
      if (num < 0) return false;
      continue;
    }
    const t = num / den;
    if (den < 0) lo = Math.max(lo, t);
    else hi = Math.min(hi, t);
    if (lo > hi) return false;
  }
  return true;
}

export function labelWidth(text: string, font: number): number {
  return text.length * font * MONO_ADVANCE + LABEL_PAD;
}

/** The diameter of a transition's number circle, in px. */
export const NUMBER_SIZE = 18;
/** The space between a number's circle and the label after it, in px. */
export const NUMBER_GAP = 2;

/** The width of what is drawn beside a line: the number's circle, then the label when there is one. */
export function markWidth(label: string | null, font: number): number {
  return label === null ? NUMBER_SIZE : NUMBER_SIZE + NUMBER_GAP + labelWidth(label, font);
}

/**
 * Candidate label centres: beside the edge at several points along it, on
 * either side, just clear of the line, nearest the middle first.
 */
function candidates(p: Point, q: Point, w: number, h: number): Point[] {
  const len = Math.hypot(q.x - p.x, q.y - p.y) || 1;
  // A unit normal; the side tried first is above the line, or right of a vertical one.
  let nx = -(q.y - p.y) / len;
  let ny = (q.x - p.x) / len;
  if (ny > 0 || (ny === 0 && nx < 0)) {
    nx = -nx;
    ny = -ny;
  }
  // How far the box's centre must sit from the line for the box to clear it.
  const clear = Math.abs(nx) * (w / 2) + Math.abs(ny) * (h / 2) + LABEL_GAP;
  const out: Point[] = [];
  for (const t of [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74, 0.18, 0.82]) {
    const x = p.x + (q.x - p.x) * t;
    const y = p.y + (q.y - p.y) * t;
    for (const extra of [0, 6, 14]) {
      for (const side of [1, -1]) out.push({ x: x + side * nx * (clear + extra), y: y + side * ny * (clear + extra) });
    }
  }
  return out;
}

/** The distance from a point to a segment. */
export function distanceToSegment(c: Point, p: Point, q: Point): number {
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((c.x - p.x) * dx + (c.y - p.y) * dy) / len2));
  return Math.hypot(c.x - p.x - dx * t, c.y - p.y - dy * t);
}

/** The gap between a box and a segment: 0 where the segment touches it. */
export function gapToSegment(b: Rect, p: Point, q: Point): number {
  if (segmentHitsRect(p, q, b)) return 0;
  const corners = [{ x: b.x1, y: b.y1 }, { x: b.x2, y: b.y1 }, { x: b.x1, y: b.y2 }, { x: b.x2, y: b.y2 }];
  const toBox = (c: Point) => Math.hypot(Math.max(b.x1 - c.x, 0, c.x - b.x2), Math.max(b.y1 - c.y, 0, c.y - b.y2));
  return Math.min(...corners.map((c) => distanceToSegment(c, p, q)), toBox(p), toBox(q));
}

function nodeRect(c: Point, spec: Spec): Rect {
  return { x1: c.x - spec.nodeW / 2, y1: c.y - spec.nodeH / 2, x2: c.x + spec.nodeW / 2, y2: c.y + spec.nodeH / 2 };
}

/** How many lines, states, other labels, and drawing edges a label box (with its clear space) runs into. */
function collisions(box: Rect, width: number, placed: readonly Rect[], boxes: readonly Rect[], segments: readonly { p: Point; q: Point }[]): number {
  const room = grow(box, LABEL_GAP);
  const outside = box.x1 < 0 || box.x2 > width || box.y1 < 0 ? 1 : 0;
  return (
    outside +
    placed.filter((r) => overlaps(r, room)).length +
    boxes.filter((r) => overlaps(r, room)).length +
    segments.filter((s) => segmentHitsRect(s.p, s.q, room)).length
  );
}

function place(spec: Spec): StateLayout {
  const nodes = [...spec.centres].map(([state, c]) => ({ state, x: c.x, y: c.y }));
  const boxes = nodes.map((n) => nodeRect(n, spec));
  const segments = diagramEdges.map((e) => {
    const a = spec.centres.get(e.from) ?? { x: 0, y: 0 };
    const b = spec.centres.get(e.to) ?? { x: 0, y: 0 };
    return { e, p: boxEdge(a, b, spec.nodeW, spec.nodeH), q: boxEdge(b, a, spec.nodeW, spec.nodeH) };
  });
  const placed: Rect[] = [];
  // The widest labels have the fewest places to go, so they are placed first.
  const order = [...segments].sort((x, y) => y.e.label.length - x.e.label.length);
  const laid = new Map<(typeof diagramEdges)[number], LaidEdge>();
  for (const { e, p, q } of order) {
    const n = diagramEdges.indexOf(e) + 1;
    const text = spec.numbered ? null : e.label;
    const w = markWidth(text, spec.labelFont);
    const h = Math.max(NUMBER_SIZE, spec.labelFont + 4);
    let best: { at: Point; box: Rect; hits: number } | null = null;
    for (const c of candidates(p, q, w, h)) {
      const box = { x1: c.x - w / 2, y1: c.y - h / 2, x2: c.x + w / 2, y2: c.y + h / 2 };
      // A label nearer another transition's line than its own reads as that one's (design review 9, finding 20).
      const own = gapToSegment(box, p, q);
      const nearer = segments.filter((o) => o.e !== e && gapToSegment(box, o.p, o.q) < own).length;
      const hits = collisions(box, spec.width, placed, boxes, segments) + nearer;
      if (best === null || hits < best.hits) best = { at: c, box, hits };
      if (hits === 0) break;
    }
    const chosen = best ?? { at: p, box: { x1: p.x, y1: p.y, x2: p.x, y2: p.y }, hits: 0 };
    placed.push(chosen.box);
    const number = { x: chosen.box.x1 + NUMBER_SIZE / 2, y: chosen.at.y };
    const labelAt = text === null ? null : { x: chosen.box.x1 + NUMBER_SIZE + NUMBER_GAP + labelWidth(text, spec.labelFont) / 2, y: chosen.at.y };
    laid.set(e, { from: e.from, to: e.to, label: e.label, n, text, p, q, at: chosen.at, box: chosen.box, number, labelAt });
  }
  const edges = diagramEdges.flatMap((e) => laid.get(e) ?? []);
  const height = Math.ceil(Math.max(...boxes.map((r) => r.y2), ...edges.map((e) => e.box.y2))) + 4;
  return { variant: spec.variant, width: spec.width, height, nodeW: spec.nodeW, nodeH: spec.nodeH, nodeFont: spec.nodeFont, labelFont: spec.labelFont, numbered: spec.numbered, nodes, edges };
}

export const wideLayout: StateLayout = place(wideSpec());
export const narrowLayout: StateLayout = place(narrowSpec());

/** The drawing for a container this many px wide (0 when unknown, for example before layout). */
export function stateLayoutFor(containerWidth: number): StateLayout {
  return containerWidth > 0 && containerWidth < WIDE_MIN_WIDTH ? narrowLayout : wideLayout;
}
