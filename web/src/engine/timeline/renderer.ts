import { EventKind, FlagAsymmetric, NodeID, SwitchState } from "../../gen/constants.ts";
import { stateName } from "../model/describe.ts";
import { formatTimeNs } from "../model/units.ts";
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
  /** Fractional playhead. */
  readonly position: number;
  readonly pxPerEvent: number;
  readonly lanes: readonly Lane[];
  readonly selectedTxn: bigint | null;
  /** The event the inspector shows, ringed. */
  readonly focus: number | null;
  /** Events on the causal chain to highlight, or null. */
  readonly chain: ReadonlySet<number> | null;
  readonly palette: TimelinePalette;
}

export interface RenderStats {
  readonly from: number;
  readonly to: number;
  readonly events: number;
  readonly flights: number;
}

/** Draws a trace as swimlanes. Implementations own no trace state of their own. */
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

export const MIN_PX_PER_EVENT = 2;
export const MAX_PX_PER_EVENT = 48;
const RULER = 24;
const PLAYHEAD_AT = 0.62;
/** A gap in virtual time larger than this is marked on the timeline. */
const GAP_NS = 20_000_000;

interface Geometry {
  readonly gutter: number;
  readonly start: number;
  readonly from: number;
  readonly to: number;
  readonly laneH: number;
}

/**
 * Canvas 2D swimlane renderer. It draws only the visible window: events are
 * columns, so culling is index arithmetic, and flights come from the model's
 * window query. There is no DOM node per event.
 */
export class CanvasTimelineRenderer implements TimelineRenderer {
  private readonly ctx: CanvasRenderingContext2D;
  private model: TimelineModel | null = null;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private readonly laneOfNode = new Int8Array(256).fill(-1);

  constructor(ctx: CanvasRenderingContext2D) {
    this.ctx = ctx;
  }

  setModel(model: TimelineModel | null): void {
    this.model = model;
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
    const length = this.model?.length ?? 0;
    const gutter = this.width < 560 ? 64 : 104;
    const plot = Math.max(1, this.width - gutter);
    const span = plot / v.pxPerEvent;
    const maxStart = Math.max(0, length + 1 - span);
    const start = Math.max(0, Math.min(v.position - span * PLAYHEAD_AT, maxStart));
    const laneH = (this.height - RULER) / Math.max(1, v.lanes.length);
    return {
      gutter,
      start,
      from: Math.max(1, Math.floor(start)),
      to: Math.min(length, Math.ceil(start + span)),
      laneH,
    };
  }

  private x(g: Geometry, seq: number, px: number): number {
    return g.gutter + (seq - g.start) * px;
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

  render(v: TimelineViewState): RenderStats {
    const ctx = this.ctx;
    const p = v.palette;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = p.bg;
    ctx.fillRect(0, 0, this.width, this.height);
    const model = this.model;
    if (model === null || v.lanes.length === 0) {
      return { from: 0, to: 0, events: 0, flights: 0 };
    }
    this.mapLanes(v.lanes);
    const g = this.geometry(v);
    this.drawLanes(g, v);
    this.drawBands(g, v, model);
    this.drawRuler(g, v, model);
    const flights = this.drawFlights(g, v, model);
    const events = this.drawEvents(g, v, model);
    this.drawPlayhead(g, v);
    this.drawLabels(g, v);
    return { from: g.from, to: g.to, events, flights };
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
    ctx.fillStyle = p.bg;
    ctx.fillRect(0, 0, g.gutter, this.height);
    ctx.font = `600 12px ${p.font}`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    v.lanes.forEach((lane, i) => {
      const y = this.laneY(g, i);
      ctx.fillStyle = laneColor(p, lane);
      ctx.fillRect(6, y - 8, 4, 16);
      ctx.fillStyle = p.text;
      ctx.fillText(lane.label, 16, y - 6);
      if (g.gutter > 64) {
        ctx.fillStyle = p.textDim;
        ctx.font = `11px ${p.font}`;
        ctx.fillText(lane.role, 16, y + 8);
        ctx.font = `600 12px ${p.font}`;
      }
    });
  }

  private drawBands(g: Geometry, v: TimelineViewState, m: TimelineModel): void {
    const ctx = this.ctx;
    const p = v.palette;
    const px = v.pxPerEvent;
    ctx.font = `11px ${p.font}`;
    ctx.textBaseline = "top";
    ctx.textAlign = "left";
    for (const b of m.partitions) {
      if (b.end < g.from || b.start > g.to) continue;
      const a = this.laneOfNode[b.node] ?? -1;
      const c = this.laneOfNode[b.peer] ?? -1;
      if (a < 0 || c < 0) continue;
      const top = RULER + g.laneH * Math.min(a, c) + g.laneH * 0.5;
      const bottom = RULER + g.laneH * Math.max(a, c) + g.laneH * 0.5;
      const x0 = Math.max(g.gutter, this.x(g, b.start, px));
      const x1 = Math.min(this.width, this.x(g, b.end, px));
      ctx.fillStyle = p.partition;
      ctx.fillRect(x0, top, x1 - x0, Math.max(6, bottom - top));
      ctx.strokeStyle = p.textDim;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(x0 + 0.5, top + 0.5, x1 - x0 - 1, Math.max(6, bottom - top) - 1);
      ctx.setLineDash([]);
      ctx.fillStyle = p.text;
      ctx.fillText((b.flags & FlagAsymmetric) !== 0 ? "one-way partition" : "partition", x0 + 4, top + 3);
    }
    for (const b of m.crashes) {
      if (b.end < g.from || b.start > g.to) continue;
      const lane = this.laneOfNode[b.node] ?? -1;
      if (lane < 0) continue;
      const top = RULER + g.laneH * lane + 3;
      const h = g.laneH - 6;
      const x0 = Math.max(g.gutter, this.x(g, b.start, px));
      const x1 = Math.min(this.width, this.x(g, b.end, px));
      ctx.fillStyle = p.crash;
      ctx.fillRect(x0, top, x1 - x0, h);
      ctx.strokeStyle = p.dropped;
      ctx.lineWidth = 1;
      ctx.beginPath();
      // Hatching marks the node as down regardless of colour perception.
      for (let x = x0 - h; x < x1; x += 10) {
        ctx.moveTo(Math.max(x0, x), top + h - Math.max(0, x0 - x));
        ctx.lineTo(Math.min(x1, x + h), top + Math.max(0, x + h - x1));
      }
      ctx.stroke();
      ctx.fillStyle = p.text;
      ctx.fillText("down", x0 + 4, top + 2);
    }
  }

  private drawRuler(g: Geometry, v: TimelineViewState, m: TimelineModel): void {
    const ctx = this.ctx;
    const p = v.palette;
    const px = v.pxPerEvent;
    const d = m.decoder;
    ctx.fillStyle = p.bg;
    ctx.fillRect(g.gutter, 0, this.width - g.gutter, RULER);
    ctx.font = `11px ${p.font}`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    const step = tickStep(px);
    const first = Math.ceil(g.from / step) * step;
    ctx.strokeStyle = p.grid;
    ctx.fillStyle = p.textDim;
    ctx.beginPath();
    for (let s = first; s <= g.to; s += step) {
      const x = Math.round(this.x(g, s, px)) + 0.5;
      ctx.moveTo(x, RULER - 6);
      ctx.lineTo(x, RULER);
      ctx.fillText(formatTimeNs(d.timeNs(s)), x + 3, RULER / 2 - 1);
    }
    ctx.stroke();
    // Long silences in virtual time (deadlines, backoff) are marked so that
    // event spacing is not mistaken for elapsed time.
    ctx.strokeStyle = p.textDim;
    ctx.setLineDash([2, 4]);
    ctx.beginPath();
    let lastLabel = -Infinity;
    for (let s = Math.max(2, g.from); s <= g.to; s++) {
      const gap = d.timeNs(s) - d.timeNs(s - 1);
      if (gap < GAP_NS) continue;
      const x = Math.round(this.x(g, s - 0.5, px)) + 0.5;
      ctx.moveTo(x, RULER);
      ctx.lineTo(x, this.height);
      if (x - lastLabel > 70) {
        ctx.fillText(`+${formatTimeNs(gap)}`, x + 3, RULER + 9);
        lastLabel = x;
      }
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }

  private alphaFor(seq: number, v: TimelineViewState, inTxn: boolean): number {
    if (v.chain !== null) return v.chain.has(seq) ? 1 : 0.25;
    const future = seq > v.position;
    const base = future ? 0.22 : 1;
    return v.selectedTxn === null || inTxn ? base : base * 0.4;
  }

  private drawFlights(g: Geometry, v: TimelineViewState, m: TimelineModel): number {
    const ctx = this.ctx;
    const px = v.pxPerEvent;
    const d = m.decoder;
    let count = 0;
    ctx.lineWidth = 1.5;
    m.forEachFlight(g.from, g.to, (i) => {
      const send = m.flightSend[i] ?? 0;
      const end = m.flightEnd[i] ?? 0;
      const status = (m.flightStatus[i] ?? 0) as FlightStatus;
      const fromNode = d.node(send);
      const toNode = d.peer(send);
      const a = fromNode === NodeID.NodeClient ? -1 : (this.laneOfNode[fromNode] ?? -1);
      const b = toNode === NodeID.NodeClient ? -1 : (this.laneOfNode[toNode] ?? -1);
      if (a < 0 && b < 0) return;
      const x0 = this.x(g, send, px);
      const x1 = this.x(g, end, px);
      // Client messages enter or leave the PSP lane from the ruler edge.
      const y0 = a < 0 ? RULER + 2 : this.laneY(g, a);
      const y1 = b < 0 ? RULER + 2 : this.laneY(g, b);
      const inTxn = v.selectedTxn !== null && d.txn(send) === v.selectedTxn;
      const onChain = v.chain !== null && v.chain.has(send) && v.chain.has(end);
      ctx.globalAlpha = this.alphaFor(end, v, inTxn);
      if (onChain) ctx.globalAlpha = 1;
      this.drawFlight(v, status, x0, y0, x1, y1, onChain);
      if (send <= v.position && v.position < end && v.chain === null) {
        // The message is in flight at the playhead: draw its head.
        const t = (v.position - send) / Math.max(1, end - send);
        ctx.globalAlpha = 1;
        ctx.fillStyle = colorFor(v.palette, status);
        ctx.beginPath();
        ctx.arc(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
      count++;
    });
    ctx.globalAlpha = 1;
    return count;
  }

  private drawFlight(v: TimelineViewState, status: FlightStatus, x0: number, y0: number, x1: number, y1: number, onChain: boolean): void {
    const ctx = this.ctx;
    const color = onChain ? v.palette.highlight : colorFor(v.palette, status);
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = onChain ? 3 : 1.5;
    if (status === FlightStatus.Delayed) ctx.setLineDash([5, 3]);
    else if (status === FlightStatus.Undelivered) ctx.setLineDash([1, 3]);
    const stopAt = status === FlightStatus.Dropped ? 0.8 : 1;
    const ex = x0 + (x1 - x0) * stopAt;
    const ey = y0 + (y1 - y0) * stopAt;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(ex, ey);
    ctx.stroke();
    ctx.setLineDash([]);
    const angle = Math.atan2(y1 - y0, x1 - x0);
    switch (status) {
      case FlightStatus.Delivered:
        arrowHead(ctx, x1, y1, angle, true);
        break;
      case FlightStatus.Duplicate:
        arrowHead(ctx, x1, y1, angle, true);
        arrowHead(ctx, x1 - 6 * Math.cos(angle), y1 - 6 * Math.sin(angle), angle, true);
        break;
      case FlightStatus.Delayed:
        ctx.beginPath();
        ctx.arc(x1, y1, 4, 0, Math.PI * 2);
        ctx.lineWidth = 1.5;
        ctx.stroke();
        break;
      case FlightStatus.Dropped:
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(ex - 4, ey - 4);
        ctx.lineTo(ex + 4, ey + 4);
        ctx.moveTo(ex + 4, ey - 4);
        ctx.lineTo(ex - 4, ey + 4);
        ctx.stroke();
        break;
      case FlightStatus.Undelivered:
        arrowHead(ctx, x1, y1, angle, false);
        break;
    }
  }

  private drawEvents(g: Geometry, v: TimelineViewState, m: TimelineModel): number {
    const ctx = this.ctx;
    const p = v.palette;
    const d = m.decoder;
    const px = v.pxPerEvent;
    let count = 0;
    let lastLabelEnd = -Infinity;
    ctx.font = `10px ${p.font}`;
    ctx.textBaseline = "bottom";
    ctx.textAlign = "left";
    for (let s = g.from; s <= g.to; s++) {
      const kind = d.kind(s);
      const lane = this.laneOfNode[d.node(s)] ?? -1;
      if (lane < 0 || kind === EventKind.EvPhase || kind === EventKind.EvEnd) continue;
      const x = this.x(g, s, px);
      const y = this.laneY(g, lane);
      const inTxn = v.selectedTxn !== null && d.txn(s) === v.selectedTxn;
      ctx.globalAlpha = this.alphaFor(s, v, inTxn);
      const accent = laneColor(p, v.lanes[lane]);
      count++;
      switch (kind) {
        case EventKind.EvTransition: {
          const terminal = d.stateTo(s) >= SwitchState.SwitchCompleted && d.stateTo(s) <= SwitchState.SwitchReversed && d.node(s) === NodeID.NodeSwitch;
          ctx.fillStyle = accent;
          ctx.fillRect(x - 4, y - 4, 8, 8);
          if (terminal) {
            ctx.strokeStyle = p.text;
            ctx.lineWidth = 1.5;
            ctx.strokeRect(x - 6, y - 6, 12, 12);
          }
          if (inTxn && px >= 6) {
            const label = stateName(d.stateTo(s));
            const w = label.length * 6;
            if (x - 4 > lastLabelEnd) {
              ctx.fillStyle = p.text;
              ctx.fillText(label, x - 4, y - 7);
              lastLabelEnd = x - 4 + w;
            }
          }
          break;
        }
        case EventKind.EvPosting:
          ctx.fillStyle = accent;
          ctx.beginPath();
          ctx.arc(x, y, 4.5, 0, Math.PI * 2);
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
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(x, y, 4.5, 0, Math.PI * 2);
          ctx.moveTo(x, y);
          ctx.lineTo(x, y - 3);
          ctx.moveTo(x, y);
          ctx.lineTo(x + 2.5, y);
          ctx.stroke();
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
          ctx.font = `10px ${p.font}`;
          ctx.textAlign = "left";
          ctx.textBaseline = "bottom";
          break;
        case EventKind.EvCrash:
        case EventKind.EvRestart:
          ctx.fillStyle = kind === EventKind.EvCrash ? p.dropped : p.delivered;
          ctx.fillRect(x - 1, y - g.laneH / 2 + 3, 2, g.laneH - 6);
          break;
        case EventKind.EvSend:
        case EventKind.EvDeliver:
        case EventKind.EvDrop:
          ctx.fillStyle = accent;
          ctx.fillRect(x - 1.5, y - 1.5, 3, 3);
          break;
        default:
          ctx.fillStyle = p.textDim;
          ctx.fillRect(x - 2, y - 2, 4, 4);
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

  private drawPlayhead(g: Geometry, v: TimelineViewState): void {
    const ctx = this.ctx;
    const x = Math.round(this.x(g, v.position, v.pxPerEvent)) + 0.5;
    if (x < g.gutter) return;
    ctx.strokeStyle = v.palette.playhead;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, this.height);
    ctx.stroke();
    ctx.fillStyle = v.palette.playhead;
    ctx.beginPath();
    ctx.moveTo(x - 5, 0);
    ctx.lineTo(x + 5, 0);
    ctx.lineTo(x, 7);
    ctx.closePath();
    ctx.fill();
  }

  hitTest(x: number, y: number, v: TimelineViewState): number | null {
    const m = this.model;
    if (m === null || x < 0 || y < RULER) return null;
    this.mapLanes(v.lanes);
    const g = this.geometry(v);
    const lane = Math.floor((y - RULER) / g.laneH);
    const center = Math.round(g.start + (x - g.gutter) / v.pxPerEvent);
    let best: number | null = null;
    let bestDist = Infinity;
    const reach = Math.max(1, Math.ceil(10 / v.pxPerEvent));
    for (let s = Math.max(1, center - reach); s <= Math.min(m.length, center + reach); s++) {
      const kind = m.decoder.kind(s);
      if (kind === EventKind.EvPhase || kind === EventKind.EvEnd) continue;
      if ((this.laneOfNode[m.decoder.node(s)] ?? -1) !== lane) continue;
      const dist = Math.abs(this.x(g, s, v.pxPerEvent) - x);
      if (dist < bestDist) {
        best = s;
        bestDist = dist;
      }
    }
    return bestDist <= Math.max(10, v.pxPerEvent / 2) ? best : null;
  }
}

function tickStep(px: number): number {
  for (const s of [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000]) {
    if (s * px >= 90) return s;
  }
  return 1000;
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
  const size = 7;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x - size * Math.cos(angle - 0.45), y - size * Math.sin(angle - 0.45));
  ctx.lineTo(x - size * Math.cos(angle + 0.45), y - size * Math.sin(angle + 0.45));
  ctx.closePath();
  if (filled) ctx.fill();
  else ctx.stroke();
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
