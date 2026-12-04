import { SwitchState } from "../../gen/constants.ts";
import { diagramEdges, diagramNodes } from "./stateDiagram.ts";

/**
 * Two drawings of the switch state machine for How it works, both in CSS
 * pixels so the SVG is drawn at its natural size and the text keeps its
 * font size: a wide one from the grid in stateDiagram.ts, and a narrow one
 * for phones that stacks the states over three columns. Labels are placed
 * clear of the states and of each other. A picture of docs/PROTOCOL.md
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
  /** Where the arrow leaves the source box and meets the target box. */
  readonly p: Point;
  readonly q: Point;
  /** The label's centre and its approximate box. */
  readonly at: Point;
  readonly box: Rect;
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
  readonly nodes: readonly LaidNode[];
  readonly edges: readonly LaidEdge[];
}

/** JetBrains Mono advances 0.6 em per character. */
const MONO_ADVANCE = 0.6;
const LABEL_PAD = 6;

interface Spec {
  readonly variant: "wide" | "narrow";
  readonly width: number;
  readonly nodeW: number;
  readonly nodeH: number;
  readonly nodeFont: number;
  readonly labelFont: number;
  /** Labels sit on their line (with a halo) rather than beside a vertical one, so each reads as its line's. */
  readonly labelsOnLine: boolean;
  readonly centres: ReadonlyMap<number, Point>;
}

const WIDE = { pad: 16, col: 280, row: 140, nodeW: 158, nodeH: 40 } as const;

function wideSpec(): Spec {
  const centres = new Map<number, Point>();
  for (const n of diagramNodes) {
    centres.set(n.state, { x: WIDE.pad + n.col * WIDE.col + WIDE.nodeW / 2, y: WIDE.pad + n.row * WIDE.row + WIDE.nodeH / 2 });
  }
  const cols = Math.max(...diagramNodes.map((n) => n.col)) + 1;
  return { variant: "wide", width: WIDE.pad * 2 + (cols - 1) * WIDE.col + WIDE.nodeW, nodeW: WIDE.nodeW, nodeH: WIDE.nodeH, nodeFont: 13, labelFont: 12, labelsOnLine: false, centres };
}

/**
 * The narrow drawing, as [state, row, column] with columns left, centre, and
 * right: a row holds one state in the centre, or one at each side. Found by
 * searching the placements for the fewest crossings and label collisions;
 * stateLayout.test.ts checks the result.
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
  return { variant: "narrow", width: NARROW.width, nodeW: NARROW.nodeW, nodeH: NARROW.nodeH, nodeFont: 12, labelFont: 11, labelsOnLine: true, centres };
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

export function labelWidth(text: string, font: number): number {
  return text.length * font * MONO_ADVANCE + LABEL_PAD;
}

/** Candidate label centres along an edge: the middle first, then further out; beside a vertical edge, either side. */
function candidates(p: Point, q: Point, w: number, font: number, onLine: boolean): Point[] {
  const out: Point[] = [];
  const horizontal = Math.abs(p.y - q.y) < 1;
  const vertical = Math.abs(p.x - q.x) < 1;
  for (const t of [0.5, 0.4, 0.6, 0.3, 0.7, 0.25, 0.75, 0.2, 0.8]) {
    const x = p.x + (q.x - p.x) * t;
    const y = p.y + (q.y - p.y) * t;
    if (vertical && !onLine) {
      out.push({ x: x + 6 + w / 2, y }, { x: x - 6 - w / 2, y });
    } else if (horizontal) {
      out.push({ x, y: y - font });
    } else {
      out.push({ x, y });
    }
  }
  return out;
}

function nodeRect(c: Point, spec: Spec): Rect {
  return { x1: c.x - spec.nodeW / 2, y1: c.y - spec.nodeH / 2, x2: c.x + spec.nodeW / 2, y2: c.y + spec.nodeH / 2 };
}

function place(spec: Spec): StateLayout {
  const nodes = [...spec.centres].map(([state, c]) => ({ state, x: c.x, y: c.y }));
  const boxes = nodes.map((n) => nodeRect(n, spec));
  const placed: Rect[] = [];
  // The widest labels have the fewest places to go, so they are placed first.
  const order = [...diagramEdges].sort((x, y) => y.label.length - x.label.length);
  const laid = new Map<(typeof diagramEdges)[number], LaidEdge>();
  for (const e of order) {
    const a = spec.centres.get(e.from) ?? { x: 0, y: 0 };
    const b = spec.centres.get(e.to) ?? { x: 0, y: 0 };
    const p = boxEdge(a, b, spec.nodeW, spec.nodeH);
    const q = boxEdge(b, a, spec.nodeW, spec.nodeH);
    const w = labelWidth(e.label, spec.labelFont);
    const h = spec.labelFont + 4;
    let best: { at: Point; box: Rect; hits: number } | null = null;
    for (const c of candidates(p, q, w, spec.labelFont, spec.labelsOnLine)) {
      const x = Math.max(w / 2 + 2, Math.min(spec.width - w / 2 - 2, c.x));
      const box = { x1: x - w / 2, y1: c.y - h / 2, x2: x + w / 2, y2: c.y + h / 2 };
      const hits = placed.filter((r) => overlaps(r, box)).length + boxes.filter((r) => overlaps(r, box)).length;
      if (best === null || hits < best.hits) best = { at: { x, y: c.y }, box, hits };
      if (hits === 0) break;
    }
    const chosen = best ?? { at: p, box: { x1: p.x, y1: p.y, x2: p.x, y2: p.y }, hits: 0 };
    placed.push(chosen.box);
    laid.set(e, { from: e.from, to: e.to, label: e.label, p, q, at: chosen.at, box: chosen.box });
  }
  const edges = diagramEdges.flatMap((e) => laid.get(e) ?? []);
  const height = Math.max(...boxes.map((r) => r.y2)) + 4;
  return { variant: spec.variant, width: spec.width, height, nodeW: spec.nodeW, nodeH: spec.nodeH, nodeFont: spec.nodeFont, labelFont: spec.labelFont, nodes, edges };
}

export const wideLayout: StateLayout = place(wideSpec());
export const narrowLayout: StateLayout = place(narrowSpec());

/** The drawing for a container this many px wide (0 when unknown, for example before layout). */
export function stateLayoutFor(containerWidth: number): StateLayout {
  return containerWidth > 0 && containerWidth < WIDE_MIN_WIDTH ? narrowLayout : wideLayout;
}
