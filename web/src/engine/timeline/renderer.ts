import { EventKind, FlagAsymmetric, NodeID, PSPState, SwitchState, TimerKind } from "../../gen/constants.ts";
import { invariantName, isNotification, isReply, messageOutcome, msgName, stateName } from "../model/describe.ts";
import { nodeName } from "../model/ids.ts";
import { formatTimeNs } from "../model/units.ts";
import { formatAxisTime, timeTicks } from "./axis.ts";
import { LabelPlacer, clampInto, layoutBadges, segmentHitsBox, type Badge, type Box, type Segment } from "./labels.ts";
import { FlightStatus, type Lane, type TimelineModel } from "./model.ts";

export interface TimelinePalette {
  readonly bg: string;
  readonly laneBg: string;
  readonly laneBgAlt: string;
  readonly grid: string;
  readonly text: string;
  readonly textDim: string;
  /** Lane accents by node: psp, switch, bank1, bank2, then one for every further bank. */
  readonly lanes: readonly string[];
  readonly delivered: string;
  readonly dropped: string;
  readonly duplicate: string;
  readonly delayed: string;
  readonly violation: string;
  readonly highlight: string;
  readonly playhead: string;
  readonly partition: string;
  readonly crash: string;
  readonly font: string;
}

export interface TimelineViewState {
  /** Fractional playhead in events. */
  readonly position: number;
  /** Virtual time at the playhead. */
  readonly playheadNs: number;
  /** Virtual time at the left edge of the plot, and nanoseconds per CSS pixel. */
  readonly t0: number;
  readonly nsPerPx: number;
  readonly lanes: readonly Lane[];
  readonly selectedTxn: bigint | null;
  /** The selected payment's events in seq order (TraceIndex.eventsOf), or null without one. */
  readonly paymentEvents: readonly number[] | null;
  /**
   * Draw all traffic. With a selected payment and this off, only that payment
   * is drawn; with it on, the rest is drawn dimmed behind it.
   */
  readonly allTraffic: boolean;
  /** The event the inspector shows, ringed. */
  readonly focus: number | null;
  /** Events on the causal chain to highlight, or null. */
  readonly chain: ReadonlySet<number> | null;
  /** Numbered steps of a violation explanation, by seq. */
  readonly steps: ReadonlyMap<number, number> | null;
  /** Show messages in flight at the playhead; off under reduced motion. */
  readonly inFlight: boolean;
  readonly palette: TimelinePalette;
}

export interface RenderStats {
  /** Seq range of the visible time window. */
  readonly from: number;
  readonly to: number;
  readonly events: number;
  readonly flights: number;
  /** Arrow labels drawn, and arrows that had no room for one. */
  readonly labels: number;
  readonly unlabelled: number;
}

/** Draws a trace as swimlanes over a linear time axis. Implementations own no trace state of their own. */
export interface TimelineRenderer {
  setModel(model: TimelineModel | null): void;
  resize(cssWidth: number, cssHeight: number, dpr: number): void;
  render(v: TimelineViewState): RenderStats;
  /** The event drawn nearest to a point in CSS pixels, or null. */
  hitTest(x: number, y: number, v: TimelineViewState): number | null;
}

/** The accent of a lane, chosen by its node so a bank keeps its colour whatever its position. */
export function laneColor(p: TimelinePalette, lane: Lane | undefined): string {
  const i = Math.max(0, (lane?.nodes[0] ?? NodeID.NodePSP) - NodeID.NodePSP);
  return p.lanes[Math.min(i, p.lanes.length - 1)] ?? p.text;
}

const RULER = 26;
const BOTTOM = 6;
const RIGHT_PAD = 12;
const NARROW = 560;
/** Shortest drawn arrow, so a message lost the instant it was sent still points somewhere. */
const MIN_ARROW_PX = 18;
/** Background events beyond this many in view are drawn as a density strip instead. */
const BACKGROUND_BUDGET = 6000;
/** Arrow labels are attempted for at most this many flights per frame. */
const LABEL_BUDGET = 240;
const CHIP_H = 16;
const LABEL_H = 15;
const FUTURE_ALPHA = 0.3;
const BACKGROUND_ALPHA = 0.35;
/** Labels avoid crossing arrows only while at most this many arrows are in view. */
const SEGMENT_BUDGET = 300;
/** Radius of a freeze-frame step badge. */
const BADGE_R = 8;
/** How far the drawn part of a lost message's arrow reaches towards its destination. */
const LOST_REACH = 0.55;
const TICK_GAP_PX = 120;

/** Width of the lane-label gutter for a canvas width. */
export function gutterFor(width: number): number {
  return width < NARROW ? 84 : 116;
}

/** Width of the time plot for a canvas width: what a viewport must span. */
export function plotWidthFor(width: number): number {
  return Math.max(1, width - gutterFor(width) - RIGHT_PAD);
}

interface Geometry {
  readonly gutter: number;
  readonly right: number;
  readonly laneH: number;
  readonly t0: number;
  readonly nsPerPx: number;
  /** Seq range whose times fall in the window, with a little slack. */
  readonly from: number;
  readonly to: number;
}

interface FlightGeo extends Segment {
  readonly i: number;
}

interface ArrowLabel {
  readonly full: string;
  readonly short: string;
  readonly color: string;
  /** Not yet reached by the playhead, or off the causal chain: drawn muted. */
  readonly dim: boolean;
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  /** Where an arrow that enters from the left edge came from, or null when its start is in view. */
  readonly origin: string | null;
}

interface PlacedText {
  readonly box: Box;
  readonly text: string;
  readonly color: string;
  /** Muted: dim text colour and a dashed border, at full opacity so it stays legible. */
  readonly dim: boolean;
  readonly seq: number;
  readonly border: string | null;
  readonly bold: boolean;
  readonly size: number;
}

/** Soft obstacles a label should not sit on: arrows, and the playhead and violation lines. */
interface Avoid {
  readonly crossesArrow: (b: Box) => boolean;
  readonly onLine: (b: Box) => boolean;
}

const ARROW_FONT = 11;
const CHIP_FONT = 10;

const terminalStates = new Set<number>([
  SwitchState.SwitchCompleted,
  SwitchState.SwitchFailed,
  SwitchState.SwitchReversed,
  PSPState.PSPCompleted,
  PSPState.PSPFailed,
  PSPState.PSPReversed,
]);

const deadlineTimers = new Set<number>([TimerKind.TimerReserveDeadline, TimerKind.TimerCreditDeadline, TimerKind.TimerClientDeadline]);

const timerLabels: Readonly<Record<number, string>> = {
  [TimerKind.TimerReserveDeadline]: "reserve deadline",
  [TimerKind.TimerCreditDeadline]: "credit deadline",
  [TimerKind.TimerClientDeadline]: "client deadline",
};

const faultSuffix: Readonly<Record<FlightStatus, string>> = {
  [FlightStatus.Delivered]: "",
  [FlightStatus.Dropped]: " (lost)",
  [FlightStatus.Duplicate]: " (dup)",
  [FlightStatus.Delayed]: " (delayed)",
  [FlightStatus.Undelivered]: " (not delivered)",
};

/**
 * Canvas 2D swimlane renderer over a linear time axis. It draws only the
 * visible window: the window's seq range comes from a binary search over
 * event times, flights from the model's window query, and the selected
 * payment's flights from a per-payment list. There is no DOM node per event.
 */
export class CanvasTimelineRenderer implements TimelineRenderer {
  private readonly ctx: CanvasRenderingContext2D;
  private model: TimelineModel | null = null;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private readonly laneOfNode = new Int8Array(256).fill(-1);
  private readonly widths = new Map<string, number>();
  /** Chips drawn in the last frame, so a click on one picks its event. */
  private chips: PlacedText[] = [];
  /** Freeze-frame step badges drawn in the last frame. */
  private badges: readonly Badge[] = [];

  constructor(ctx: CanvasRenderingContext2D) {
    this.ctx = ctx;
  }

  setModel(model: TimelineModel | null): void {
    this.model = model;
  }

  /** Text drawn on the plot in the last frame: state chips, deadline and violation labels, arrow labels. */
  get texts(): readonly { readonly box: Box; readonly text: string; readonly seq: number }[] {
    return this.chips;
  }

  /** Freeze-frame step badges drawn in the last frame, at their centres. */
  get stepBadges(): readonly Badge[] {
    return this.badges;
  }

  resize(cssWidth: number, cssHeight: number, dpr: number): void {
    this.width = cssWidth;
    this.height = cssHeight;
    this.dpr = dpr;
    const canvas = this.ctx.canvas as HTMLCanvasElement | undefined;
    if (canvas !== undefined) {
      canvas.width = Math.round(cssWidth * dpr);
      canvas.height = Math.round(cssHeight * dpr);
    }
  }

  private geometry(v: TimelineViewState): Geometry {
    const m = this.model;
    const gutter = gutterFor(this.width);
    const right = this.width - RIGHT_PAD;
    const laneH = (this.height - RULER - BOTTOM) / Math.max(1, v.lanes.length);
    const slack = MIN_ARROW_PX * v.nsPerPx;
    const tFrom = v.t0 - slack;
    const tTo = v.t0 + (right - gutter) * v.nsPerPx + slack;
    const from = m === null ? 1 : Math.max(1, m.firstAtOrAfter(tFrom));
    const to = m === null ? 0 : Math.min(m.length, m.lastAtOrBefore(tTo));
    return { gutter, right, laneH, t0: v.t0, nsPerPx: v.nsPerPx, from, to };
  }

  private x(g: Geometry, t: number): number {
    return g.gutter + (t - g.t0) / g.nsPerPx;
  }

  private laneY(g: Geometry, lane: number): number {
    return RULER + g.laneH * (lane + 0.5);
  }

  private mapLanes(lanes: readonly Lane[]): void {
    this.laneOfNode.fill(-1);
    lanes.forEach((lane, i) => {
      for (const n of lane.nodes) this.laneOfNode[n] = i;
    });
  }

  private lane(node: number): number {
    return this.laneOfNode[node] ?? -1;
  }

  private textWidth(text: string, font: string): number {
    const key = `${font}|${text}`;
    let w = this.widths.get(key);
    if (w === undefined) {
      this.ctx.font = font;
      const m = this.ctx.measureText(text) as TextMetrics | undefined;
      w = m?.width ?? text.length * 6.6;
      if (this.widths.size > 4000) this.widths.clear();
      this.widths.set(key, w);
    }
    return w;
  }

  render(v: TimelineViewState): RenderStats {
    const ctx = this.ctx;
    const p = v.palette;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = p.bg;
    ctx.fillRect(0, 0, this.width, this.height);
    this.chips = [];
    this.badges = [];
    const model = this.model;
    if (model === null || v.lanes.length === 0) {
      return { from: 0, to: 0, events: 0, flights: 0, labels: 0, unlabelled: 0 };
    }
    this.mapLanes(v.lanes);
    const g = this.geometry(v);
    this.drawLanes(g, v);
    this.drawBands(g, v, model);
    this.drawGrid(g, v);
    ctx.save();
    ctx.beginPath();
    ctx.rect(g.gutter, RULER, g.right - g.gutter, this.height - RULER);
    ctx.clip();
    const focusOnly = v.selectedTxn !== null && !v.allTraffic;
    let background = 0;
    if (v.selectedTxn !== null && v.allTraffic) background = this.drawBackground(g, v, model);
    const fg = focusOnly || v.selectedTxn !== null ? this.paymentLayer(g, v, model) : this.trafficLayer(g, v, model);
    ctx.restore();
    this.drawRuler(g, v, model);
    this.drawLabels(g, v);
    return { from: g.from, to: g.to, events: fg.events + background, flights: fg.flights, labels: fg.labels, unlabelled: fg.unlabelled };
  }

  private drawLanes(g: Geometry, v: TimelineViewState): void {
    const ctx = this.ctx;
    const p = v.palette;
    v.lanes.forEach((_, i) => {
      ctx.fillStyle = i % 2 === 0 ? p.laneBg : p.laneBgAlt;
      ctx.fillRect(g.gutter, RULER + g.laneH * i, this.width - g.gutter, g.laneH);
      ctx.strokeStyle = p.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      const y = Math.round(this.laneY(g, i)) + 0.5;
      ctx.moveTo(g.gutter, y);
      ctx.lineTo(this.width, y);
      ctx.stroke();
    });
  }

  private drawLabels(g: Geometry, v: TimelineViewState): void {
    const ctx = this.ctx;
    const p = v.palette;
    ctx.globalAlpha = 1;
    ctx.fillStyle = p.bg;
    ctx.fillRect(0, 0, g.gutter, this.height);
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    v.lanes.forEach((lane, i) => {
      const y = this.laneY(g, i);
      ctx.fillStyle = laneColor(p, lane);
      ctx.fillRect(6, y - 12, 4, 24);
      ctx.fillStyle = p.text;
      ctx.font = `600 12px ${p.font}`;
      ctx.fillText(lane.label, 16, y - 6);
      ctx.fillStyle = p.textDim;
      ctx.font = `10px ${p.font}`;
      ctx.fillText(lane.role, 16, y + 8);
    });
  }

  /** Node-down and partition periods: quiet bands with a label, below everything else. */
  private drawBands(g: Geometry, v: TimelineViewState, m: TimelineModel): void {
    const ctx = this.ctx;
    const p = v.palette;
    ctx.font = `10px ${p.font}`;
    ctx.textBaseline = "top";
    ctx.textAlign = "left";
    const span = (start: number, end: number): [number, number] | null => {
      const x0 = Math.max(g.gutter, this.x(g, m.timeOf(start)));
      const x1 = Math.min(this.width, this.x(g, m.timeOf(end)));
      return x1 < g.gutter || x0 > this.width ? null : [x0, Math.max(x0 + 2, x1)];
    };
    for (const b of m.partitions) {
      const a = this.lane(b.node);
      const c = this.lane(b.peer);
      const s = span(b.start, b.end);
      if (a < 0 || c < 0 || s === null) continue;
      const top = this.laneY(g, Math.min(a, c));
      const h = Math.max(8, this.laneY(g, Math.max(a, c)) - top);
      this.band(p, s[0], s[1], top, h, (b.flags & FlagAsymmetric) !== 0 ? "one-way partition" : "partition", g.gutter);
    }
    for (const b of m.crashes) {
      const lane = this.lane(b.node);
      const s = span(b.start, b.end);
      if (lane < 0 || s === null) continue;
      this.band(p, s[0], s[1], RULER + g.laneH * lane + 2, g.laneH - 4, `${nodeName(b.node)} down`, g.gutter);
    }
  }

  private band(p: TimelinePalette, x0: number, x1: number, top: number, h: number, label: string, gutter: number): void {
    const ctx = this.ctx;
    ctx.globalAlpha = 0.55;
    ctx.fillStyle = p.grid;
    ctx.fillRect(x0, top, x1 - x0, h);
    ctx.globalAlpha = 0.6;
    ctx.strokeStyle = p.textDim;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(x0, top + 0.5);
    ctx.lineTo(x1, top + 0.5);
    ctx.moveTo(x0, top + h - 0.5);
    ctx.lineTo(x1, top + h - 0.5);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    ctx.fillStyle = p.textDim;
    ctx.fillText(label, Math.max(gutter, x0) + 4, top + 3);
  }

  private drawGrid(g: Geometry, v: TimelineViewState): void {
    const ctx = this.ctx;
    const { ticks } = timeTicks(g.t0, g.t0 + (g.right - g.gutter) * g.nsPerPx, g.nsPerPx, TICK_GAP_PX);
    ctx.strokeStyle = v.palette.grid;
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.7;
    ctx.beginPath();
    for (const t of ticks) {
      const x = Math.round(this.x(g, t.ns)) + 0.5;
      ctx.moveTo(x, RULER);
      ctx.lineTo(x, this.height);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  /** The time axis, and the playhead with its time, which tick labels never overlap. */
  private drawRuler(g: Geometry, v: TimelineViewState, m: TimelineModel): void {
    const ctx = this.ctx;
    const p = v.palette;
    ctx.globalAlpha = 1;
    ctx.fillStyle = p.bg;
    ctx.fillRect(g.gutter, 0, this.width - g.gutter, RULER);
    const tEnd = g.t0 + (g.right - g.gutter) * g.nsPerPx;
    const { step, ticks } = timeTicks(g.t0, tEnd, g.nsPerPx, TICK_GAP_PX);
    const font = `11px ${p.font}`;
    ctx.font = font;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    const head = this.playheadBox(g, v, m, step, tEnd);
    ctx.strokeStyle = p.grid;
    ctx.fillStyle = p.textDim;
    ctx.beginPath();
    let lastEnd = -Infinity;
    for (const t of ticks) {
      const x = Math.round(this.x(g, t.ns)) + 0.5;
      ctx.moveTo(x, RULER - 6);
      ctx.lineTo(x, RULER);
      const w = this.textWidth(t.label, font);
      const box = { x: x + 3, y: 2, w, h: RULER - 4 };
      const clear = head === null || box.x + box.w + 4 < head.box.x || box.x > head.box.x + head.box.w + 4;
      if (clear && box.x > lastEnd + 8 && box.x + w <= this.width) {
        ctx.fillText(t.label, box.x, RULER / 2);
        lastEnd = box.x + w;
      }
    }
    ctx.stroke();
    ctx.strokeStyle = p.grid;
    ctx.beginPath();
    ctx.moveTo(g.gutter, RULER - 0.5);
    ctx.lineTo(this.width, RULER - 0.5);
    ctx.stroke();
    this.drawPlayhead(v, head);
  }

  private playheadBox(g: Geometry, v: TimelineViewState, m: TimelineModel, step: number, tEnd: number): PlayheadLabel | null {
    if (m.length === 0) return null;
    const x = this.x(g, v.playheadNs);
    const font = `600 11px ${v.palette.font}`;
    const side: -1 | 0 | 1 = x < g.gutter ? -1 : x > g.right ? 1 : 0;
    const time = formatAxisTime(v.playheadNs, step / 10, tEnd);
    const text = side === -1 ? `< playhead ${time}` : side === 1 ? `playhead ${time} >` : time;
    const w = this.textWidth(text, font) + 10;
    const bx = side === -1 ? g.gutter + 2 : side === 1 ? this.width - w - 2 : clampInto(x - w / 2, w, g.gutter, this.width);
    return { box: { x: bx, y: 3, w, h: RULER - 6 }, text, x, side };
  }

  private drawPlayhead(v: TimelineViewState, head: PlayheadLabel | null): void {
    if (head === null) return;
    const ctx = this.ctx;
    const p = v.palette;
    if (head.side === 0) {
      const x = Math.round(head.x) + 0.5;
      ctx.strokeStyle = p.playhead;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, RULER);
      ctx.lineTo(x, this.height);
      ctx.stroke();
    }
    const b = head.box;
    ctx.fillStyle = head.side === 0 ? p.playhead : p.bg;
    ctx.strokeStyle = p.playhead;
    ctx.lineWidth = 1;
    roundRect(ctx, b.x, b.y, b.w, b.h, 3);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = head.side === 0 ? p.bg : p.playhead;
    ctx.font = `600 11px ${p.font}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(head.text, b.x + b.w / 2, b.y + b.h / 2 + 0.5);
    ctx.textAlign = "left";
  }

  /** Every flight and event in view, dimmed and unlabelled, behind the selected payment. */
  private drawBackground(g: Geometry, v: TimelineViewState, m: TimelineModel): number {
    const ctx = this.ctx;
    const p = v.palette;
    const d = m.decoder;
    const txn = v.selectedTxn;
    if (g.to - g.from > BACKGROUND_BUDGET) return this.drawDensity(g, v, m);
    ctx.globalAlpha = BACKGROUND_ALPHA;
    ctx.strokeStyle = p.textDim;
    ctx.lineWidth = 1;
    ctx.beginPath();
    m.forEachFlight(g.from, g.to, (i) => {
      const send = m.flightSend[i] ?? 0;
      if (d.txn(send) === txn) return;
      const geo = this.flightGeometry(g, m, i);
      if (geo === null) return;
      ctx.moveTo(geo.x0, geo.y0);
      ctx.lineTo(geo.x1, geo.y1);
    });
    ctx.stroke();
    ctx.fillStyle = p.textDim;
    let n = 0;
    for (let s = g.from; s <= g.to; s++) {
      const lane = this.lane(d.node(s));
      const k = d.kind(s);
      if (lane < 0 || k === EventKind.EvPhase || k === EventKind.EvEnd || k === EventKind.EvDeliver || k === EventKind.EvSend) continue;
      ctx.fillRect(this.x(g, m.timeOf(s)) - 1.5, this.laneY(g, lane) - 1.5, 3, 3);
      n++;
    }
    ctx.globalAlpha = 1;
    return n;
  }

  /** Events per pixel column and lane, for windows too dense to draw one by one. */
  private drawDensity(g: Geometry, v: TimelineViewState, m: TimelineModel): number {
    const ctx = this.ctx;
    const d = m.decoder;
    const cols = Math.max(1, Math.ceil((g.right - g.gutter) / 2));
    const lanes = v.lanes.length;
    const bins = new Uint16Array(cols * lanes);
    let max = 1;
    for (let s = g.from; s <= g.to; s++) {
      const lane = this.lane(d.node(s));
      if (lane < 0) continue;
      const c = Math.floor((this.x(g, m.timeOf(s)) - g.gutter) / 2);
      if (c < 0 || c >= cols) continue;
      const i = lane * cols + c;
      const n = (bins[i] ?? 0) + 1;
      bins[i] = n;
      if (n > max) max = n;
    }
    ctx.fillStyle = v.palette.textDim;
    for (let lane = 0; lane < lanes; lane++) {
      const y = this.laneY(g, lane);
      for (let c = 0; c < cols; c++) {
        const n = bins[lane * cols + c] ?? 0;
        if (n === 0) continue;
        const h = 2 + (n / max) * (g.laneH * 0.5);
        ctx.globalAlpha = BACKGROUND_ALPHA;
        ctx.fillRect(g.gutter + c * 2, y - h / 2, 2, h);
      }
    }
    ctx.globalAlpha = 1;
    return g.to - g.from + 1;
  }

  private flightGeometry(g: Geometry, m: TimelineModel, i: number): { x0: number; y0: number; x1: number; y1: number } | null {
    const d = m.decoder;
    const send = m.flightSend[i] ?? 0;
    const end = m.flightEnd[i] ?? 0;
    const from = d.node(send);
    const to = d.peer(send);
    const a = from === NodeID.NodeClient ? -1 : this.lane(from);
    const b = to === NodeID.NodeClient ? -1 : this.lane(to);
    if (a < 0 && b < 0) return null;
    const x0 = this.x(g, m.timeOf(send));
    let x1 = this.x(g, end > m.length ? m.endNs : m.timeOf(end));
    if (x1 - x0 < MIN_ARROW_PX) x1 = x0 + MIN_ARROW_PX;
    if (x1 < g.gutter - MIN_ARROW_PX || x0 > this.width + MIN_ARROW_PX) return null;
    // Client messages enter or leave the PSP lane from the top edge.
    const y0 = a < 0 ? RULER + 4 : this.laneY(g, a);
    const y1 = b < 0 ? RULER + 4 : this.laneY(g, b);
    return { x0, y0, x1, y1 };
  }

  /** Every message in view, drawn and labelled, when no payment is selected. */
  private trafficLayer(g: Geometry, v: TimelineViewState, m: TimelineModel): LayerStats {
    const flights: number[] = [];
    if (g.to - g.from > BACKGROUND_BUDGET) {
      return { events: this.drawDensity(g, v, m), flights: 0, labels: 0, unlabelled: 0 };
    }
    m.forEachFlight(g.from, g.to, (i) => flights.push(i));
    const events: number[] = [];
    for (let s = g.from; s <= g.to; s++) events.push(s);
    return this.drawLayer(g, v, m, flights, events);
  }

  /** The selected payment: its messages, state changes, postings, timers, and violation. */
  private paymentLayer(g: Geometry, v: TimelineViewState, m: TimelineModel): LayerStats {
    const txn = v.selectedTxn;
    if (txn === null) return { events: 0, flights: 0, labels: 0, unlabelled: 0 };
    const flights: number[] = [];
    for (const i of m.flightsOf(txn)) {
      const send = m.flightSend[i] ?? 0;
      const end = m.flightEnd[i] ?? 0;
      if (end >= g.from && send <= g.to) flights.push(i);
    }
    const events = (v.paymentEvents ?? []).filter((s) => s >= g.from && s <= g.to);
    return this.drawLayer(g, v, m, flights, events);
  }

  private alpha(v: TimelineViewState, seq: number): number {
    if (v.chain !== null) return v.chain.has(seq) ? 1 : 0.45;
    return seq > v.position ? FUTURE_ALPHA : 1;
  }

  private drawLayer(g: Geometry, v: TimelineViewState, m: TimelineModel, flights: readonly number[], events: readonly number[]): LayerStats {
    const placer = new LabelPlacer({ x: g.gutter + 2, y: RULER + 2, w: g.right - g.gutter - 2, h: this.height - RULER - 4 });
    const geos: FlightGeo[] = [];
    for (const i of flights) {
      const geo = this.flightGeometry(g, m, i);
      if (geo !== null) geos.push({ i, ...geo });
    }
    const avoid = this.obstacles(g, v, m, events, geos);
    // Step badges sit on their events and claim their space first.
    const badges = this.layoutSteps(g, v, m);
    const inset = BADGE_R - 2;
    for (const b of badges) placer.block({ x: b.x - inset, y: b.y - inset, w: 2 * inset, h: 2 * inset });
    // Labels claim space in order of importance: the violation, state chips, deadlines, then arrows.
    const texts = events.length <= LABEL_BUDGET * 2 ? this.placeEventTexts(g, v, m, events, placer, avoid) : [];
    const arrows: ArrowLabel[] = [];
    for (const geo of geos) arrows.push(this.drawFlight(v, m, geo, g.gutter));
    const drawn = this.drawEventGlyphs(g, v, m, events);
    let labels = 0;
    let unlabelled = 0;
    const arrowTexts: PlacedText[] = [];
    for (const a of arrows.slice(0, LABEL_BUDGET)) {
      const placed = this.placeArrowLabel(v, a, placer, avoid);
      if (placed === null) unlabelled++;
      else {
        arrowTexts.push(placed);
        labels++;
      }
      const origin = this.placeOrigin(v, a, placer, avoid);
      if (origin !== null) arrowTexts.push(origin);
    }
    unlabelled += Math.max(0, arrows.length - LABEL_BUDGET);
    for (const t of [...arrowTexts, ...texts]) this.drawText(v.palette, t);
    this.chips = [...texts, ...arrowTexts];
    this.drawInFlight(g, v, m, flights);
    this.drawBadges(v.palette, badges);
    return { events: drawn, flights: flights.length, labels, unlabelled };
  }

  /** The arrows in view, and the vertical playhead and violation lines, as soft obstacles for labels. */
  private obstacles(g: Geometry, v: TimelineViewState, m: TimelineModel, events: readonly number[], geos: readonly Segment[]): Avoid {
    const segments = geos.length <= SEGMENT_BUDGET ? geos : [];
    const lines: number[] = [];
    const head = this.x(g, v.playheadNs);
    if (head >= g.gutter && head <= g.right) lines.push(head);
    if (events.length <= LABEL_BUDGET * 2) {
      for (const s of events) if (m.decoder.kind(s) === EventKind.EvViolation) lines.push(this.x(g, m.timeOf(s)));
    }
    return {
      crossesArrow: (b) => segments.some((seg) => segmentHitsBox(seg, b)),
      onLine: (b) => lines.some((x) => x > b.x - 3 && x < b.x + b.w + 3),
    };
  }

  private drawFlight(v: TimelineViewState, m: TimelineModel, geo: FlightGeo, left: number): ArrowLabel {
    const ctx = this.ctx;
    const p = v.palette;
    const d = m.decoder;
    const i = geo.i;
    const send = m.flightSend[i] ?? 0;
    const end = m.flightEnd[i] ?? 0;
    const status = (m.flightStatus[i] ?? 0) as FlightStatus;
    const reply = isReply(d.msg(send));
    const onChain = v.chain !== null && v.chain.has(send) && (v.chain.has(end) || end > m.length);
    const color = onChain ? p.highlight : colorFor(p, status);
    const alpha = onChain ? 1 : this.alpha(v, send);
    const { x0, y0, x1, y1 } = geo;
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = onChain ? 2.5 : 1.5;
    if (status === FlightStatus.Undelivered) ctx.setLineDash([1, 3]);
    else if (reply) ctx.setLineDash([6, 3]);
    const lost = status === FlightStatus.Dropped;
    const stopAt = lost ? LOST_REACH : 1;
    const ex = x0 + (x1 - x0) * stopAt;
    const ey = y0 + (y1 - y0) * stopAt;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(ex, ey);
    ctx.stroke();
    ctx.setLineDash([]);
    const angle = Math.atan2(y1 - y0, x1 - x0);
    switch (status) {
      case FlightStatus.Dropped:
        cross(ctx, ex, ey, 4.5);
        this.ghost(ex, ey, x1, y1, alpha);
        break;
      case FlightStatus.Duplicate:
        arrowHead(ctx, x1, y1, angle, !reply);
        arrowHead(ctx, x1 - 7 * Math.cos(angle), y1 - 7 * Math.sin(angle), angle, !reply);
        break;
      case FlightStatus.Delayed:
        arrowHead(ctx, x1, y1, angle, !reply);
        clock(ctx, (x0 + x1) / 2, (y0 + y1) / 2, 5, p.bg);
        break;
      case FlightStatus.Undelivered:
        arrowHead(ctx, x1, y1, angle, false);
        break;
      case FlightStatus.Delivered:
        arrowHead(ctx, x1, y1, angle, !reply);
        break;
    }
    ctx.globalAlpha = 1;
    const name = msgName(d.msg(send));
    const outcome = reply ? messageOutcome(d, send) : null;
    // The switch's terminal push to the PSP reads apart from an answer to a poll.
    const notice = isNotification(d, send);
    const suffix = faultSuffix[status];
    // A lost message names where it was going: its cross can fall on a lane between the two.
    const to = lost ? ` to ${nodeName(d.peer(send))}` : "";
    const enters = x0 < left && x1 > left + MIN_ARROW_PX;
    return {
      full: notice ? `notify ${outcome ?? ""}${suffix}` : `${name}${outcome === null ? "" : ` ${outcome}`}${to}${suffix}`,
      short: notice ? `notify${suffix}` : `${name}${suffix}`,
      color: status === FlightStatus.Delivered ? p.text : color,
      dim: alpha < 1,
      x0,
      y0,
      x1: ex,
      y1: ey,
      origin: enters ? `from ${nodeName(d.node(send))}, ${formatTimeNs(m.timeOf(send))}` : null,
    };
  }

  /** The rest of a lost message's path, faint and dashed, ending in an open ring at its destination. */
  private ghost(ex: number, ey: number, x1: number, y1: number, alpha: number): void {
    const ctx = this.ctx;
    ctx.globalAlpha = alpha * 0.45;
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    ctx.moveTo(ex, ey);
    ctx.lineTo(x1, y1);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(x1, y1, 3, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  private placeArrowLabel(v: TimelineViewState, a: ArrowLabel, placer: LabelPlacer, avoid: Avoid): PlacedText | null {
    const font = `600 ${ARROW_FONT}px ${v.palette.font}`;
    const candidates: Box[] = [];
    const texts: string[] = [];
    // Only the part of the arrow inside the plot can carry its label.
    const dx = a.x1 - a.x0;
    const left = gutterFor(this.width);
    const right = this.width - RIGHT_PAD;
    const lo = dx <= 0 ? 0 : Math.max(0, (left - a.x0) / dx);
    const hi = dx <= 0 ? 1 : Math.min(1, (right - a.x0) / dx);
    if (hi <= lo) return null;
    for (const text of a.full === a.short ? [a.full] : [a.full, a.short]) {
      const w = this.textWidth(text, font) + 6;
      for (const f0 of [0.5, 0.3, 0.7, 0.15, 0.85]) {
        const f = lo + (hi - lo) * f0;
        const cx = a.x0 + dx * f;
        const cy = a.y0 + (a.y1 - a.y0) * f;
        candidates.push({ x: cx - w / 2, y: cy - LABEL_H - 3, w, h: LABEL_H });
        candidates.push({ x: cx - w / 2, y: cy + 3, w, h: LABEL_H });
        candidates.push({ x: cx + 4, y: cy - LABEL_H / 2, w, h: LABEL_H });
        candidates.push({ x: cx - w - 4, y: cy - LABEL_H / 2, w, h: LABEL_H });
        texts.push(text, text, text, text);
      }
    }
    const box = placer.placePreferring(candidates, (b) => avoid.onLine(b) || avoid.crossesArrow(b));
    if (box === null) return null;
    const text = texts[candidates.indexOf(box)] ?? a.short;
    return { box, text, color: a.color, dim: a.dim, seq: 0, border: null, bold: true, size: ARROW_FONT };
  }

  /** For an arrow that enters from the left edge: where and when it was sent. */
  private placeOrigin(v: TimelineViewState, a: ArrowLabel, placer: LabelPlacer, avoid: Avoid): PlacedText | null {
    if (a.origin === null) return null;
    const left = gutterFor(this.width);
    const dx = a.x1 - a.x0;
    const f = dx <= 0 ? 0 : (left - a.x0) / dx;
    const cy = a.y0 + (a.y1 - a.y0) * f;
    const w = this.textWidth(a.origin, `${CHIP_FONT}px ${v.palette.font}`) + 6;
    const x = left + 4;
    const candidates = [
      { x, y: cy - LABEL_H - 3, w, h: LABEL_H },
      { x, y: cy + 3, w, h: LABEL_H },
    ];
    const box = placer.placePreferring(candidates, (b) => avoid.onLine(b) || avoid.crossesArrow(b));
    return box === null ? null : { box, text: a.origin, color: a.color, dim: a.dim, seq: 0, border: null, bold: false, size: CHIP_FONT };
  }

  /** Places state chips, the violation, and deadline labels before any arrow label. */
  private placeEventTexts(g: Geometry, v: TimelineViewState, m: TimelineModel, events: readonly number[], placer: LabelPlacer, avoid: Avoid): PlacedText[] {
    const d = m.decoder;
    const p = v.palette;
    const out: PlacedText[] = [];
    const font = `600 10px ${p.font}`;
    const order = [...events].sort((a, b) => rank(d.kind(a)) - rank(d.kind(b)) || a - b);
    for (const s of order) {
      const kind = d.kind(s);
      const lane = this.lane(d.node(s));
      if (lane < 0) continue;
      const x = this.x(g, m.timeOf(s));
      const y = this.laneY(g, lane);
      let text: string | null = null;
      let color = p.text;
      let border: string | null = null;
      let bold = false;
      if (kind === EventKind.EvTransition) {
        text = stateName(d.stateTo(s));
        border = laneColor(p, v.lanes[lane]);
        bold = terminalStates.has(d.stateTo(s));
      } else if (kind === EventKind.EvViolation) {
        text = `${invariantName(d.result(s))} broken`;
        color = p.violation;
        border = p.violation;
        bold = true;
      } else if (kind === EventKind.EvTimer && deadlineTimers.has(d.result(s))) {
        text = timerLabels[d.result(s)] ?? "deadline";
        color = p.textDim;
      }
      if (text === null) continue;
      const w = this.textWidth(text, font) + (border === null ? 4 : 10);
      const left = clampInto(x - 5, w, g.gutter + 2, g.right - 2);
      const rows = border === null ? [y + 8, y - 8 - CHIP_H, y + 10 + CHIP_H] : [y - 8 - CHIP_H, y + 8, y - 10 - 2 * CHIP_H, y + 10 + CHIP_H];
      const candidates: Box[] = [];
      for (const top of rows) {
        candidates.push({ x: left, y: top, w, h: CHIP_H });
        candidates.push({ x: clampInto(left + w / 2 + 6, w, g.gutter + 2, g.right - 2), y: top, w, h: CHIP_H });
        candidates.push({ x: clampInto(x + 6, w, g.gutter + 2, g.right - 2), y: top, w, h: CHIP_H });
        candidates.push({ x: clampInto(x - w - 6, w, g.gutter + 2, g.right - 2), y: top, w, h: CHIP_H });
      }
      // Chips keep off arrows; the violation and deadline labels, which have no border, also keep off the
      // playhead and the violation line. State chips stay put while the playhead passes.
      const soft = kind !== EventKind.EvTransition ? (b: Box) => avoid.onLine(b) || avoid.crossesArrow(b) : avoid.crossesArrow;
      const box = placer.placePreferring(candidates, soft);
      if (box !== null) out.push({ box, text, color, dim: this.alpha(v, s) < 1, seq: s, border, bold, size: CHIP_FONT });
    }
    return out;
  }

  /**
   * A label on an opaque pill of the background colour, so lines behind it
   * never cross its text. Muted labels keep full opacity for contrast and
   * show their state with the dim text colour and a dashed border.
   */
  private drawText(p: TimelinePalette, t: PlacedText): void {
    const ctx = this.ctx;
    const b = t.box;
    ctx.globalAlpha = 1;
    ctx.fillStyle = p.bg;
    roundRect(ctx, b.x, b.y, b.w, b.h, 3);
    ctx.fill();
    if (t.border !== null) {
      ctx.strokeStyle = t.dim ? p.textDim : t.border;
      ctx.lineWidth = t.bold && !t.dim ? 2 : 1;
      if (t.dim) ctx.setLineDash([3, 2]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.fillStyle = t.dim ? p.textDim : t.color;
    ctx.font = `${t.bold || t.border === null ? 600 : 500} ${t.size}px ${p.font}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(t.text, b.x + b.w / 2, b.y + b.h / 2 + 0.5);
    ctx.textAlign = "left";
  }

  private drawEventGlyphs(g: Geometry, v: TimelineViewState, m: TimelineModel, events: readonly number[]): number {
    const ctx = this.ctx;
    const p = v.palette;
    const d = m.decoder;
    let count = 0;
    for (const s of events) {
      const kind = d.kind(s);
      const lane = this.lane(d.node(s));
      if (lane < 0 || kind === EventKind.EvPhase || kind === EventKind.EvEnd) continue;
      const x = this.x(g, m.timeOf(s));
      if (x < g.gutter - 12 || x > this.width + 12) continue;
      const y = this.laneY(g, lane);
      ctx.globalAlpha = this.alpha(v, s);
      const accent = laneColor(p, v.lanes[lane]);
      count++;
      switch (kind) {
        case EventKind.EvTransition:
          ctx.fillStyle = accent;
          ctx.fillRect(x - 4, y - 4, 8, 8);
          break;
        case EventKind.EvPosting:
          ctx.fillStyle = accent;
          ctx.beginPath();
          ctx.arc(x, y, 5, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = p.bg;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(x - 2.5, y);
          ctx.lineTo(x + 2.5, y);
          ctx.stroke();
          break;
        case EventKind.EvTimer:
          ctx.strokeStyle = accent;
          clock(ctx, x, y, 5, p.bg);
          break;
        case EventKind.EvIgnored:
          ctx.strokeStyle = p.textDim;
          ctx.lineWidth = 1.5;
          ctx.strokeRect(x - 3.5, y - 3.5, 7, 7);
          ctx.beginPath();
          ctx.moveTo(x - 3.5, y + 3.5);
          ctx.lineTo(x + 3.5, y - 3.5);
          ctx.stroke();
          break;
        case EventKind.EvViolation:
          ctx.globalAlpha = 1;
          ctx.strokeStyle = p.violation;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(x, RULER);
          ctx.lineTo(x, this.height);
          ctx.stroke();
          diamond(ctx, x, y, 9, p.violation);
          ctx.fillStyle = p.bg;
          ctx.font = `700 11px ${p.font}`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText("!", x, y + 0.5);
          ctx.textAlign = "left";
          break;
        case EventKind.EvCrash:
        case EventKind.EvRestart:
          ctx.fillStyle = kind === EventKind.EvCrash ? p.dropped : p.textDim;
          ctx.fillRect(x - 1, y - g.laneH / 2 + 3, 2, g.laneH - 6);
          break;
        case EventKind.EvSend:
          ctx.fillStyle = accent;
          ctx.fillRect(x - 1.5, y - 1.5, 3, 3);
          break;
        default:
          break;
      }
      if (v.focus === s) {
        ctx.globalAlpha = 1;
        ctx.strokeStyle = p.highlight;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(x, y, 9, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
    return count;
  }

  /** A dot on each arrow whose message is in flight at the playhead. */
  private drawInFlight(g: Geometry, v: TimelineViewState, m: TimelineModel, flights: readonly number[]): void {
    if (!v.inFlight || v.chain !== null) return;
    const ctx = this.ctx;
    for (const i of flights) {
      const send = m.flightSend[i] ?? 0;
      const end = m.flightEnd[i] ?? 0;
      if (!(send <= v.position && v.position < end)) continue;
      const geo = this.flightGeometry(g, m, i);
      if (geo === null) continue;
      const status = (m.flightStatus[i] ?? 0) as FlightStatus;
      const span = geo.x1 - geo.x0;
      const px = this.x(g, v.playheadNs);
      let f = span <= 0 ? 1 : (px - geo.x0) / span;
      if (status === FlightStatus.Dropped) f = Math.min(f, 0.55);
      f = Math.max(0, Math.min(1, f));
      ctx.globalAlpha = 1;
      ctx.fillStyle = colorFor(v.palette, status);
      ctx.strokeStyle = v.palette.bg;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(geo.x0 + span * f, geo.y0 + (geo.y1 - geo.y0) * f, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }

  /**
   * Positions of the numbered badges of a violation explanation: on each
   * step's event, moved sideways along the lane when steps share an instant,
   * and clear of the violation's diamond.
   */
  private layoutSteps(g: Geometry, v: TimelineViewState, m: TimelineModel): Badge[] {
    if (v.steps === null) return [];
    const d = m.decoder;
    const points: Badge[] = [];
    const diamonds: Box[] = [];
    for (const [seq, n] of v.steps) {
      if (seq < 1 || seq > m.length) continue;
      const lane = this.lane(d.node(seq));
      const client = d.node(seq) === NodeID.NodeClient;
      if (lane < 0 && !client) continue;
      const x = this.x(g, m.timeOf(seq));
      if (x < g.gutter - BADGE_R || x > g.right + BADGE_R) continue;
      // The client has no lane: its messages meet the PSP lane at the top edge, and so does its badge.
      const y = client ? RULER + BADGE_R + 2 : this.laneY(g, lane);

      points.push({ x, y, n });
      if (d.kind(seq) === EventKind.EvViolation) diamonds.push({ x: x - 9, y: y - 9, w: 18, h: 18 });
    }
    points.sort((a, b) => a.n - b.n);
    return layoutBadges(points, BADGE_R, diamonds, g.gutter, g.right);
  }

  /** Draws the step badges where layoutSteps put them. */
  private drawBadges(p: TimelinePalette, badges: readonly Badge[]): void {
    const ctx = this.ctx;
    this.badges = badges;
    for (const { x, y, n } of badges) {
      ctx.globalAlpha = 1;
      ctx.fillStyle = p.highlight;
      ctx.strokeStyle = p.bg;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x, y, BADGE_R, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = p.bg;
      ctx.font = `700 10px ${p.font}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(n), x, y + 0.5);
      ctx.textAlign = "left";
    }
  }

  hitTest(x: number, y: number, v: TimelineViewState): number | null {
    const m = this.model;
    if (m === null || x < 0 || y < RULER) return null;
    for (const c of this.chips) {
      const b = c.box;
      if (c.seq > 0 && x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) return c.seq;
    }
    this.mapLanes(v.lanes);
    const g = this.geometry(v);
    const lane = Math.floor((y - RULER) / g.laneH);
    const reach = 10;
    const lo = m.firstAtOrAfter(g.t0 + (x - g.gutter - reach) * g.nsPerPx);
    const hi = m.lastAtOrBefore(g.t0 + (x - g.gutter + reach) * g.nsPerPx);
    const only = v.selectedTxn !== null && !v.allTraffic ? new Set(v.paymentEvents ?? []) : null;
    let best: number | null = null;
    let bestDist = Infinity;
    for (let s = Math.max(1, lo); s <= Math.min(m.length, hi, lo + 400); s++) {
      if (only !== null && !only.has(s)) continue;
      const kind = m.decoder.kind(s);
      if (kind === EventKind.EvPhase || kind === EventKind.EvEnd || kind === EventKind.EvDeliver) continue;
      if (this.lane(m.decoder.node(s)) !== lane) continue;
      const dist = Math.abs(this.x(g, m.timeOf(s)) - x);
      // Events at the same instant share a point; the latest of them wins.
      if (dist <= bestDist) {
        best = s;
        bestDist = dist;
      }
    }
    return bestDist <= reach ? best : null;
  }
}

interface PlayheadLabel {
  readonly box: Box;
  readonly text: string;
  readonly x: number;
  /** -1 or 1 when the playhead is left or right of the window, 0 when in it. */
  readonly side: -1 | 0 | 1;
}

interface LayerStats {
  readonly events: number;
  readonly flights: number;
  readonly labels: number;
  readonly unlabelled: number;
}

/** Placement priority of an event's label: lower goes first. */
function rank(kind: number): number {
  switch (kind) {
    case EventKind.EvViolation:
      return 0;
    case EventKind.EvTransition:
      return 1;
    default:
      return 2;
  }
}

function colorFor(p: TimelinePalette, s: FlightStatus): string {
  switch (s) {
    case FlightStatus.Delivered:
      return p.delivered;
    case FlightStatus.Dropped:
      return p.dropped;
    case FlightStatus.Duplicate:
      return p.duplicate;
    case FlightStatus.Delayed:
      return p.delayed;
    case FlightStatus.Undelivered:
      return p.textDim;
  }
}

function arrowHead(ctx: CanvasRenderingContext2D, x: number, y: number, angle: number, filled: boolean): void {
  const size = 8;
  ctx.beginPath();
  ctx.moveTo(x - size * Math.cos(angle - 0.42), y - size * Math.sin(angle - 0.42));
  ctx.lineTo(x, y);
  ctx.lineTo(x - size * Math.cos(angle + 0.42), y - size * Math.sin(angle + 0.42));
  if (filled) {
    ctx.closePath();
    ctx.fill();
  } else {
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
}

function cross(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(x - r, y - r);
  ctx.lineTo(x + r, y + r);
  ctx.moveTo(x + r, y - r);
  ctx.lineTo(x - r, y + r);
  ctx.stroke();
}

/** A clock face: a ring with two hands, filled with the background so it reads over a line. */
function clock(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, fill: string): void {
  ctx.fillStyle = fill;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x, y - r + 1.5);
  ctx.moveTo(x, y);
  ctx.lineTo(x + r - 2, y);
  ctx.stroke();
}

function diamond(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string): void {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.lineTo(x + r, y);
  ctx.lineTo(x, y + r);
  ctx.lineTo(x - r, y);
  ctx.closePath();
  ctx.fill();
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.lineTo(x + w, y + h - r);
  ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
  ctx.lineTo(x + r, y + h);
  ctx.arcTo(x, y + h, x, y + h - r, r);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}
