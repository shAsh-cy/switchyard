import { EventKind, FlagAsymmetric, NodeID, PSPState, SwitchState, TimerKind } from "../../gen/constants.ts";
import { invariantName, isNotification, isReply, messageOutcome, msgName, stateName } from "../model/describe.ts";
import { nodeName } from "../model/ids.ts";
import { formatTimeNs } from "../model/units.ts";
import { timeTicks } from "./axis.ts";
import { LabelPlacer, clampInto, clusterXs, layoutBadges, moveOffLines, segmentHitsBox, type Badge, type Box, type Segment } from "./labels.ts";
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
  /** Events of the selected payment before and after the visible window, counted by the edge notes. */
  readonly before: number;
  readonly after: number;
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
/** The row under the lanes that holds the notes about the window: events beyond its edges, labels left out. */
const NOTE_H = LABEL_H + 6;
const FUTURE_ALPHA = 0.3;
const BACKGROUND_ALPHA = 0.5;
/** Labels avoid crossing arrows only while at most this many arrows are in view. */
const SEGMENT_BUDGET = 300;
/** Radius of a freeze-frame step badge. */
const BADGE_R = 8;
/** How far the drawn part of a lost message's arrow reaches towards its destination. */
const LOST_REACH = 0.55;
const TICK_GAP_PX = 120;
/** The ruler aims for at least this many ticks, each at least TICK_FLOOR_PX apart. */
const MIN_TICKS = 5;
const TICK_FLOOR_PX = 64;
/** Arrows without room for a label, closer than this many pixels, share one "+N unlabelled" note. */
const SUMMARY_GAP_PX = 48;
/** Arrows with the same label closer than this many pixels share one label with a count. */
const REPEAT_GAP_PX = 220;
/** On a narrow plot only this many arrows nearest the playhead carry a label. */
const NEAR_ARROWS = 3;
/** Alpha of the selected payment's arrows that are not on a freeze-frame's chain. */
const QUIET_ALPHA = 0.22;
/** Lane roles shortened when the full text does not fit the gutter. */
const SHORT_ROLES: Readonly<Record<string, string>> = {
  "payer and payee bank": "both",
  "payer PSP": "PSP",
};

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
  /** Bottom of the lanes; the note row lies below it. */
  readonly bottom: number;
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
  readonly send: number;
  /** Seq of the delivery or drop, or length + 1 when neither was recorded. */
  readonly end: number;
  /** On the highlighted causal chain. */
  readonly onChain: boolean;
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
  /** Where and when an arrow that leaves by the right edge arrives, or null when its end is in view. */
  readonly dest: string | null;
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
  /** Text alone, without a pill: the name of a band. */
  readonly plain?: boolean;
  /** The point a label placed away from its arrow points at. */
  readonly leader?: { readonly x: number; readonly y: number };
}

/** Soft obstacles a label should not sit on: arrows, and the violation lines. */
interface Avoid {
  readonly crossesArrow: (b: Box) => boolean;
  readonly onLine: (b: Box) => boolean;
}

/** Which labels a frame asks for (CanvasTimelineRenderer.labelMode). */
type LabelMode = "all" | "near" | "chain";

/** The state shared by the label passes of one frame. */
interface Placing {
  readonly placer: LabelPlacer;
  readonly avoid: Avoid;
  /** x of each label that found no room, for the "+N unlabelled" notes. */
  readonly missed: number[];
  readonly mode: LabelMode;
  /** Event labels: state chips and the violation, or deadlines. */
  readonly which: "violation" | "states" | "deadlines";
}

/** A node-down or partition band in view. */
interface BandView {
  readonly x0: number;
  readonly x1: number;
  readonly top: number;
  readonly h: number;
  readonly label: string;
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
  /** The context being drawn on: the visible canvas, or one of the scene layers. */
  private ctx: CanvasRenderingContext2D;
  private readonly main: CanvasRenderingContext2D;
  /**
   * Off-screen layers for the parts of a frame that change only when an
   * event is passed or the window moves: the lanes and grid below the
   * playhead, and the messages, glyphs, and labels above it. Playback frames
   * between two events only copy them and draw the playhead, the messages in
   * flight, and the ruler. Off unless the caller passes a layer factory
   * (offscreenLayer): the recorder draws only when the current event
   * changes, so each of its draws is a new scene and layers would only add
   * copies. Without layers every frame draws everything.
   */
  private layers: { readonly below: CanvasRenderingContext2D; readonly above: CanvasRenderingContext2D } | null;
  /** The view the layers were drawn for, and what that draw reported. */
  private scene: { readonly v: TimelineViewState; readonly stats: LayerStats & { readonly from: number; readonly to: number } } | null = null;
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
  /** Flights of the last scene, for the in-flight dots. */
  private flights: readonly number[] = [];
  private tickCache: { t0: number; nsPerPx: number; gutter: number; right: number; ticks: ReturnType<typeof timeTicks> } | null = null;

  constructor(ctx: CanvasRenderingContext2D, layers: (() => CanvasRenderingContext2D | null) | null = null) {
    this.ctx = ctx;
    this.main = ctx;
    const below = layers?.() ?? null;
    const above = below === null ? null : (layers?.() ?? null);
    this.layers = below !== null && above !== null ? { below, above } : null;
  }

  setModel(model: TimelineModel | null): void {
    this.model = model;
    this.scene = null;
  }

  /**
   * Forgets measured text widths and redraws everything on the next frame.
   * Call it once the web fonts have loaded: widths measured in a fallback
   * face would size label boxes for the wrong glyphs.
   */
  clearTextCache(): void {
    this.widths.clear();
    this.scene = null;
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
    // Resizing a canvas clears it and drops the cached scene: skip it when nothing changed.
    if (cssWidth === this.width && cssHeight === this.height && dpr === this.dpr && cssWidth > 0) return;
    this.width = cssWidth;
    this.height = cssHeight;
    this.dpr = dpr;
    this.scene = null;
    for (const c of [this.main, this.layers?.below, this.layers?.above]) {
      const canvas = c?.canvas as HTMLCanvasElement | OffscreenCanvas | undefined;
      if (canvas !== undefined) {
        canvas.width = Math.round(cssWidth * dpr);
        canvas.height = Math.round(cssHeight * dpr);
      }
    }
  }

  private geometry(v: TimelineViewState): Geometry {
    const m = this.model;
    const gutter = gutterFor(this.width);
    const right = this.width - RIGHT_PAD;
    const bottom = this.height - NOTE_H;
    const laneH = (bottom - RULER) / Math.max(1, v.lanes.length);
    const slack = MIN_ARROW_PX * v.nsPerPx;
    const tFrom = v.t0 - slack;
    const tTo = v.t0 + (right - gutter) * v.nsPerPx + slack;
    const from = m === null ? 1 : Math.max(1, m.firstAtOrAfter(tFrom));
    const to = m === null ? 0 : Math.min(m.length, m.lastAtOrBefore(tTo));
    return { gutter, right, bottom, laneH, t0: v.t0, nsPerPx: v.nsPerPx, from, to };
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
    const main = this.main;
    const model = this.model;
    if (model === null || v.lanes.length === 0) {
      this.ctx = main;
      this.clear(v.palette, true);
      this.chips = [];
      this.badges = [];
      this.flights = [];
      this.scene = null;
      return { from: 0, to: 0, events: 0, flights: 0, labels: 0, unlabelled: 0, before: 0, after: 0 };
    }
    this.mapLanes(v.lanes);
    const g = this.geometry(v);
    const layers = this.layers;
    let stats: LayerStats & { from: number; to: number };
    if (layers === null) {
      this.ctx = main;
      this.clear(v.palette, true);
      this.drawBackdrop(g, v, model);
      this.drawPlayheadLine(g, v);
      stats = this.drawScene(g, v, model);
    } else {
      const cached = this.scene;
      if (cached !== null && sameScene(cached.v, v)) {
        stats = cached.stats;
      } else {
        this.ctx = layers.below;
        this.clear(v.palette, true);
        this.drawBackdrop(g, v, model);
        this.ctx = layers.above;
        this.clear(v.palette, false);
        stats = this.drawScene(g, v, model);
        this.scene = { v, stats };
      }
      this.ctx = main;
      main.setTransform(1, 0, 0, 1, 0, 0);
      main.globalAlpha = 1;
      main.drawImage(layers.below.canvas, 0, 0);
      main.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      this.drawPlayheadLine(g, v);
      main.setTransform(1, 0, 0, 1, 0, 0);
      main.drawImage(layers.above.canvas, 0, 0);
      main.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    }
    this.drawOverlay(g, v, model);
    return { ...stats, from: g.from, to: g.to };
  }

  /** Fills the canvas with the background, or with transparency for the layer above the playhead. */
  private clear(p: TimelinePalette, opaque: boolean): void {
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    if (opaque) {
      ctx.fillStyle = p.bg;
      ctx.fillRect(0, 0, this.width * this.dpr, this.height * this.dpr);
    } else {
      ctx.clearRect(0, 0, this.width * this.dpr, this.height * this.dpr);
    }
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  /** Below the playhead: lanes, node-down and partition bands, grid lines. */
  private drawBackdrop(g: Geometry, v: TimelineViewState, model: TimelineModel): void {
    this.drawLanes(g, v);
    this.drawBands(g, v, model);
    this.drawGrid(g, v);
  }

  /** Above the playhead: messages, events, labels, step badges, and the lane names. */
  private drawScene(g: Geometry, v: TimelineViewState, model: TimelineModel): LayerStats & { from: number; to: number } {
    const ctx = this.ctx;
    this.chips = [];
    this.badges = [];
    ctx.save();
    ctx.beginPath();
    ctx.rect(g.gutter, RULER, g.right - g.gutter, this.height - RULER);
    ctx.clip();
    let background = 0;
    if (v.selectedTxn !== null && v.allTraffic) background = this.drawBackground(g, v, model);
    const fg = v.selectedTxn !== null ? this.paymentLayer(g, v, model) : this.trafficLayer(g, v, model);
    ctx.restore();
    this.drawLabels(g, v);
    return { ...fg, events: fg.events + background, from: g.from, to: g.to };
  }

  /** Drawn on every frame: messages in flight at the playhead, and the ruler with the playhead's time. */
  private drawOverlay(g: Geometry, v: TimelineViewState, model: TimelineModel): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.beginPath();
    ctx.rect(g.gutter, RULER, g.right - g.gutter, this.height - RULER);
    ctx.clip();
    this.drawInFlight(g, v, model, this.flights);
    ctx.restore();
    this.drawRuler(g, v, model);
  }

  private drawPlayheadLine(g: Geometry, v: TimelineViewState): void {
    const x = this.x(g, v.playheadNs);
    if (x < g.gutter || x > g.right) return;
    const ctx = this.ctx;
    ctx.globalAlpha = 1;
    ctx.strokeStyle = v.palette.playhead;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(x) + 0.5, RULER);
    ctx.lineTo(Math.round(x) + 0.5, this.height);
    ctx.stroke();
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
    const room = g.gutter - 20;
    v.lanes.forEach((lane, i) => {
      const y = this.laneY(g, i);
      ctx.fillStyle = laneColor(p, lane);
      ctx.fillRect(6, y - 12, 4, 24);
      ctx.fillStyle = p.text;
      const nameFont = `600 12px ${p.font}`;
      ctx.font = nameFont;
      ctx.fillText(this.fit(lane.label, nameFont, room), 16, lane.role === "" ? y : y - 6);

      ctx.fillStyle = p.textDim;
      const roleFont = `10px ${p.font}`;
      ctx.font = roleFont;
      const role = this.textWidth(lane.role, roleFont) <= room ? lane.role : (SHORT_ROLES[lane.role] ?? lane.role);
      ctx.fillText(this.fit(role, roleFont, room), 16, y + 8);
    });
  }

  /** The text, cut with an ellipsis if it is wider than `room`, so it never runs into the plot. */
  private fit(text: string, font: string, room: number): string {
    if (this.textWidth(text, font) <= room) return text;
    let n = text.length - 1;
    while (n > 1 && this.textWidth(`${text.slice(0, n)}…`, font) > room) n--;
    return `${text.slice(0, n)}…`;
  }

  /** Node-down and partition periods in view, with their extent and a name. */
  private bandsInView(g: Geometry, m: TimelineModel): BandView[] {
    const out: BandView[] = [];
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
      out.push({ x0: s[0], x1: s[1], top, h, label: (b.flags & FlagAsymmetric) !== 0 ? "one-way partition" : "partition" });
    }
    for (const b of m.crashes) {
      const lane = this.lane(b.node);
      const s = span(b.start, b.end);
      if (lane < 0 || s === null) continue;
      out.push({ x0: s[0], x1: s[1], top: RULER + g.laneH * lane + 2, h: g.laneH - 4, label: `${nodeName(b.node)} down` });
    }
    return out;
  }

  /**
   * Node-down and partition periods: a flat tint with a thin top edge, below
   * everything else. Their names are placed with the other labels
   * (placeBandLabels), so no chip or arrow label covers them.
   */
  private drawBands(g: Geometry, v: TimelineViewState, m: TimelineModel): void {
    const ctx = this.ctx;
    const p = v.palette;
    for (const b of this.bandsInView(g, m)) {
      ctx.globalAlpha = 0.5;
      ctx.fillStyle = p.grid;
      ctx.fillRect(b.x0, b.top, b.x1 - b.x0, b.h);
      ctx.globalAlpha = 0.4;
      ctx.strokeStyle = p.textDim;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(b.x0, Math.round(b.top) + 0.5);
      ctx.lineTo(b.x1, Math.round(b.top) + 0.5);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  /** The names of the bands in view, inside the band at its left (or at the plot's left edge), drawn without a pill. */
  private placeBandLabels(g: Geometry, v: TimelineViewState, m: TimelineModel, placer: LabelPlacer): PlacedText[] {
    const out: PlacedText[] = [];
    const font = `500 ${CHIP_FONT}px ${v.palette.font}`;
    for (const b of this.bandsInView(g, m)) {
      const w = this.textWidth(b.label, font) + 6;
      const x = Math.max(g.gutter + 2, b.x0 + 2);
      const end = Math.min(b.x1, g.right);
      // Inside the band where it is wide enough, else starting at it; at its top, its bottom, or its middle.
      const xs = x + w <= end ? [x, end - w - 2, (x + end - w) / 2] : [x];
      const ys = [b.top + 2, b.top + b.h - LABEL_H - 2, b.top + (b.h - LABEL_H) / 2];
      const box = placer.place(xs.flatMap((cx) => ys.map((cy) => ({ x: cx, y: cy, w, h: LABEL_H }))));

      if (box !== null) out.push({ box, text: b.label, color: v.palette.textDim, dim: false, seq: 0, border: null, bold: false, size: CHIP_FONT, plain: true });
    }
    return out;
  }

  private drawGrid(g: Geometry, v: TimelineViewState): void {
    const ctx = this.ctx;
    const { ticks } = this.ticks(g);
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
    const { ticks } = this.ticks(g);
    const font = `11px ${p.font}`;
    ctx.font = font;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    const head = this.playheadBox(g, v, m);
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

  /** Round ticks for the window: TICK_GAP_PX apart, or closer (down to TICK_FLOOR_PX) to make MIN_TICKS. */
  private ticks(g: Geometry): ReturnType<typeof timeTicks> {
    // The ruler is drawn on every frame; its ticks change only with the view.
    const c = this.tickCache;
    if (c !== null && c.t0 === g.t0 && c.nsPerPx === g.nsPerPx && c.gutter === g.gutter && c.right === g.right) return c.ticks;
    const ticks = timeTicks(g.t0, g.t0 + (g.right - g.gutter) * g.nsPerPx, g.nsPerPx, TICK_GAP_PX, MIN_TICKS, TICK_FLOOR_PX);
    this.tickCache = { t0: g.t0, nsPerPx: g.nsPerPx, gutter: g.gutter, right: g.right, ticks };
    return ticks;
  }

  /**
   * The playhead's label: the time of the event it is on, in the same format
   * as the position readout under the timeline, so the two always agree.
   */
  private playheadBox(g: Geometry, v: TimelineViewState, m: TimelineModel): PlayheadLabel | null {
    if (m.length === 0) return null;
    const x = this.x(g, v.playheadNs);
    const font = `600 11px ${v.palette.font}`;
    const side: -1 | 0 | 1 = x < g.gutter ? -1 : x > g.right ? 1 : 0;
    const seq = Math.floor(v.position);
    const time = seq >= 1 ? formatTimeNs(m.timeOf(seq)) : formatTimeNs(v.playheadNs);
    const text = side === -1 ? `< playhead ${time}` : side === 1 ? `playhead ${time} >` : time;
    const w = this.textWidth(text, font) + 10;
    const bx = side === -1 ? g.gutter + 2 : side === 1 ? this.width - w - 2 : clampInto(x - w / 2, w, g.gutter, this.width);
    return { box: { x: bx, y: 3, w, h: RULER - 6 }, text, x, side };
  }

  private drawPlayhead(v: TimelineViewState, head: PlayheadLabel | null): void {
    if (head === null) return;
    const ctx = this.ctx;
    const p = v.palette;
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
      this.flights = [];
      return { events: this.drawDensity(g, v, m), flights: 0, labels: 0, unlabelled: 0, before: 0, after: 0 };
    }
    m.forEachFlight(g.from, g.to, (i) => flights.push(i));
    const events: number[] = [];
    for (let s = g.from; s <= g.to; s++) events.push(s);
    return this.drawLayer(g, v, m, flights, events, null);
  }

  /** The selected payment: its messages, state changes, postings, timers, and violation. */
  private paymentLayer(g: Geometry, v: TimelineViewState, m: TimelineModel): LayerStats {
    const txn = v.selectedTxn;
    if (txn === null) return { events: 0, flights: 0, labels: 0, unlabelled: 0, before: 0, after: 0 };
    const flights: number[] = [];
    for (const i of m.flightsOf(txn)) {
      const send = m.flightSend[i] ?? 0;
      const end = m.flightEnd[i] ?? 0;
      if (end >= g.from && send <= g.to) flights.push(i);
    }
    const all = v.paymentEvents ?? [];
    const events = all.filter((s) => s >= g.from && s <= g.to);
    // The payment's events outside the window, by time, for the edge notes.
    const tLeft = g.t0;
    const tRight = g.t0 + (g.right - g.gutter) * g.nsPerPx;
    // Events are in seq order, so in time order: two binary searches split them.
    /** How many of the payment's events come before time t (or at it, with `inclusive`). */
    const countBefore = (t: number, inclusive: boolean) => {
      let lo = 0;
      let hi = all.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        const tm = m.timeOf(all[mid] ?? 0);
        if (tm < t || (inclusive && tm === t)) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    const before = all.slice(0, countBefore(tLeft, false));
    const after = all.slice(countBefore(tRight, true));
    return this.drawLayer(g, v, m, flights, events, { before, after });
  }

  private alpha(v: TimelineViewState, seq: number): number {
    if (v.chain !== null) return v.chain.has(seq) ? 1 : 0.45;
    return seq > v.position ? FUTURE_ALPHA : 1;
  }

  /**
   * Which labels a frame asks for. On a freeze-frame only its chain is
   * labelled and the rest of the payment is drawn quietly; on a narrow plot
   * only the arrows nearest the playhead; otherwise every arrow, nearest the
   * playhead first.
   */
  private labelMode(v: TimelineViewState): LabelMode {
    if (v.steps !== null && v.chain !== null) return "chain";
    return this.width < NARROW ? "near" : "all";
  }

  private drawLayer(
    g: Geometry,
    v: TimelineViewState,
    m: TimelineModel,
    flights: readonly number[],
    events: readonly number[],
    outside: { readonly before: readonly number[]; readonly after: readonly number[] } | null,
  ): LayerStats {
    const placer = new LabelPlacer({ x: g.gutter + 2, y: RULER + 2, w: g.right - g.gutter - 4, h: g.bottom - RULER - 4 });
    this.flights = flights;
    const mode = this.labelMode(v);
    const geos: FlightGeo[] = [];
    for (const i of flights) {
      const geo = this.flightGeometry(g, m, i);
      if (geo !== null) geos.push({ i, ...geo });
    }
    const labelled = events.length <= LABEL_BUDGET * 2;
    const avoid = this.obstacles(g, m, events, geos);
    // Arrows and glyphs are drawn first and their markers recorded: no label may cover a cross, a clock, an
    // arrowhead, or an event's glyph. Above the budgets labels are not attempted, so markers are not needed.
    const marks: Box[] | null = labelled && geos.length <= SEGMENT_BUDGET ? [] : null;
    const arrows = geos.map((geo) => this.drawFlight(v, m, geo, g, mode, marks));
    const drawn = this.drawEventGlyphs(g, v, m, events, mode, marks);
    // Then hard obstacles: step badges, markers, and the playhead line.
    const badges = this.layoutSteps(g, v, m, geos);
    for (const b of badges) placer.block(badgeBox(b));
    for (const b of marks ?? []) placer.block(b);
    const head = this.x(g, v.playheadNs);
    if (head >= g.gutter && head <= g.right) placer.block({ x: head - 1, y: RULER, w: 2, h: g.bottom - RULER });
    // Labels claim space in order of importance: bands, the violation and state chips, arrows, then deadlines.
    const bands = labelled ? this.placeBandLabels(g, v, m, placer) : [];
    const missed: number[] = [];
    const pass = (which: Placing["which"]) => (labelled ? this.placeEventTexts(g, v, m, events, { placer, avoid, missed, mode, which }) : []);
    const violation = pass("violation");
    // On a narrow plot the arrows nearest the playhead go before the state chips.
    const early = mode === "near" ? [] : pass("states");
    const arrowTexts = this.placeArrowLabels(g, v, arrows, { placer, avoid, missed, mode, which: "states" });
    const states = [...violation, ...early, ...(mode === "near" ? pass("states") : [])];
    const deadlines = labelled ? this.placeEventTexts(g, v, m, events, { placer, avoid, missed, mode, which: "deadlines" }) : [];
    // Notes about the window share the row under the lanes, so they never cover a lane: the edge notes and
    // the "+N unlabelled" ones. When a summary finds no room, the edge notes take their short forms.
    let notes: PlacedText[] = [];
    let summaries: PlacedText[] = [];
    const wanted = clusterXs(missed, SUMMARY_GAP_PX).length;
    for (const compact of [false, true]) {
      const notePlacer = new LabelPlacer({ x: g.gutter + 2, y: g.bottom + 1, w: g.right - g.gutter - 4, h: NOTE_H - 1 });
      if (head >= g.gutter && head <= g.right) notePlacer.block({ x: head - 1, y: g.bottom, w: 2, h: NOTE_H });
      const n = outside === null ? [] : this.placeEdgeNotes(g, v, m, outside, notePlacer, compact);
      const s = this.placeSummaries(g, v.palette, missed, notePlacer);
      // The short forms only when they make room for more summaries.
      if (!compact || s.length > summaries.length) {
        notes = n;
        summaries = s;
      }
      if (summaries.length === wanted) break;
    }
    for (const t of [...bands, ...arrowTexts.texts, ...states, ...deadlines, ...summaries, ...notes]) this.drawText(v.palette, t);
    this.chips = [...states, ...deadlines, ...arrowTexts.texts, ...summaries, ...notes, ...bands];
    this.drawBadges(v.palette, badges);
    return {
      events: drawn,
      flights: flights.length,
      labels: arrowTexts.labels,
      unlabelled: arrowTexts.unlabelled,
      before: outside?.before.length ?? 0,
      after: outside?.after.length ?? 0,
    };
  }

  /**
   * Labels the arrows that ask for one (see labelMode), nearest the playhead
   * first. Arrows with the same label close together share one label with a
   * count ("x3"), placed on the one nearest the playhead.
   */
  private placeArrowLabels(g: Geometry, v: TimelineViewState, arrows: readonly ArrowLabel[], o: Placing): { texts: PlacedText[]; labels: number; unlabelled: number } {
    const pos = Math.floor(v.position);
    const dist = (a: ArrowLabel) => Math.min(Math.abs(a.send - pos), Math.abs(a.end - pos));
    let wanted = o.mode === "chain" ? arrows.filter((a) => a.onChain) : [...arrows];
    if (o.mode === "near") wanted = wanted.sort((a, b) => dist(a) - dist(b) || a.send - b.send).slice(0, NEAR_ARROWS);
    wanted = collapseRepeats(wanted, (a) => this.visibleMid(a, g), dist);
    wanted.sort((a, b) => Number(b.onChain) - Number(a.onChain) || dist(a) - dist(b) || a.send - b.send);
    const texts: PlacedText[] = [];
    let labels = 0;
    let unlabelled = 0;
    for (const a of wanted.slice(0, LABEL_BUDGET)) {
      // With few labels asked for (a narrow plot, a freeze-frame), a label may sit further off with a leader line.
      const placed = this.placeArrowLabel(v, a, o.placer, o.avoid, o.mode !== "all");
      if (placed === null) {
        unlabelled++;
        const mid = this.visibleMid(a, g);
        if (mid !== null) o.missed.push(mid);
      } else {
        texts.push(placed);
        labels++;
      }
      for (const edge of [this.placeOrigin(v, a, o.placer, o.avoid), this.placeDest(v, a, o.placer, o.avoid)]) {
        if (edge !== null) texts.push(edge);
      }
    }
    unlabelled += Math.max(0, wanted.length - LABEL_BUDGET);
    return { texts, labels, unlabelled };
  }

  /** The x of the middle of an arrow's part inside the plot, or null when none of it is. */
  private visibleMid(a: ArrowLabel, g: Geometry): number | null {
    const lo = Math.max(g.gutter, Math.min(a.x0, a.x1));
    const hi = Math.min(g.right, Math.max(a.x0, a.x1));
    return hi < lo ? null : (lo + hi) / 2;
  }

  /**
   * Labels that found no room, summarised per cluster as "+N unlabelled" in
   * the note row, so a dense burst never reads as fewer messages than it
   * holds. A note that finds no room either is left out; the event table
   * lists every event.
   */
  private placeSummaries(g: Geometry, p: TimelinePalette, missed: readonly number[], placer: LabelPlacer): PlacedText[] {
    const out: PlacedText[] = [];
    const font = `600 ${CHIP_FONT}px ${p.font}`;
    const y = g.bottom + 3;
    for (const c of clusterXs(missed, SUMMARY_GAP_PX)) {
      const text = `+${String(c.n)} unlabelled`;
      const w = this.textWidth(text, font) + 8;
      const candidates: Box[] = [];
      for (const dx of [0, w / 2 + 4, -w / 2 - 4, w + 8, -w - 8]) candidates.push({ x: c.x - w / 2 + dx, y, w, h: LABEL_H });
      const box = placer.place(candidates);
      if (box !== null) out.push({ box, text, color: p.textDim, dim: false, seq: 0, border: p.textDim, bold: false, size: CHIP_FONT });
    }
    return out;
  }

  /**
   * Notes at the ends of the note row when the selected payment has events
   * outside the window: how many, and the time of the first or last of them,
   * so a view fitted to a dense opening still says that the payment goes on.
   * A note too long for the row is shortened; a click on one moves to the
   * nearest of those events.
   */
  private placeEdgeNotes(
    g: Geometry,
    v: TimelineViewState,
    m: TimelineModel,
    outside: { readonly before: readonly number[]; readonly after: readonly number[] },
    placer: LabelPlacer,
    compact: boolean,
  ): PlacedText[] {
    const p = v.palette;
    const font = `600 ${CHIP_FONT}px ${p.font}`;
    const out: PlacedText[] = [];
    const y = g.bottom + 3;
    const note = (texts: readonly string[], right: boolean, seq: number) => {
      for (const text of texts) {
        const w = this.textWidth(text, font) + 8;
        const box = placer.place([{ x: right ? g.right - 2 - w : g.gutter + 2, y, w, h: LABEL_H }]);
        if (box !== null) {
          out.push({ box, text, color: p.text, dim: false, seq, border: p.textDim, bold: false, size: CHIP_FONT });
          return;
        }
      }
    };
    const after = outside.after;
    const last = after.at(-1);
    if (last !== undefined) {
      const n = `${String(after.length)} more`;
      const forms = [`${n} ${eventsWord(after.length)} until ${formatTimeNs(m.timeOf(last))} →`, `${n} until ${formatTimeNs(m.timeOf(last))} →`, `${n} ${eventsWord(after.length)} →`, `${n} →`];
      // A narrow plot keeps the short forms, so the notes leave room in the row for the "+N unlabelled" ones.
      note(compact ? forms.slice(2) : forms, true, after[0] ?? 0);
    }
    const before = outside.before;
    const first = before[0];
    if (first !== undefined) {
      const n = `${String(before.length)} earlier`;
      const forms = [`← ${n} ${eventsWord(before.length)} from ${formatTimeNs(m.timeOf(first))}`, `← ${n} from ${formatTimeNs(m.timeOf(first))}`, `← ${n} ${eventsWord(before.length)}`, `← ${n}`];
      note(compact ? forms.slice(2) : forms, false, before.at(-1) ?? 0);

    }
    return out;
  }

  /** The arrows in view and the violation lines, as soft obstacles for labels. */
  private obstacles(g: Geometry, m: TimelineModel, events: readonly number[], geos: readonly Segment[]): Avoid {
    const segments = geos.length <= SEGMENT_BUDGET ? geos : [];
    const lines: number[] = [];
    if (events.length <= LABEL_BUDGET * 2) {
      for (const s of events) if (m.decoder.kind(s) === EventKind.EvViolation) lines.push(this.x(g, m.timeOf(s)));
    }
    return {
      crossesArrow: (b) => segments.some((seg) => segmentHitsBox(seg, b)),
      onLine: (b) => lines.some((x) => x > b.x - 3 && x < b.x + b.w + 3),
    };
  }

  private drawFlight(v: TimelineViewState, m: TimelineModel, geo: FlightGeo, g: Geometry, mode: LabelMode, marks: Box[] | null): ArrowLabel {
    const left = g.gutter;
    const ctx = this.ctx;
    const p = v.palette;
    const d = m.decoder;
    const i = geo.i;
    const send = m.flightSend[i] ?? 0;
    const end = m.flightEnd[i] ?? 0;
    const status = (m.flightStatus[i] ?? 0) as FlightStatus;
    const reply = isReply(d.msg(send));
    const onChain = v.chain !== null && v.chain.has(send) && (v.chain.has(end) || end > m.length);
    // On a freeze-frame the payment's other messages stay as faint context.
    const quiet = mode === "chain" && !onChain;
    const color = onChain ? p.highlight : colorFor(p, status);
    const alpha = onChain ? 1 : quiet ? QUIET_ALPHA : this.alpha(v, send);
    const { x0, y0, x1, y1 } = geo;
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = onChain ? 2.5 : quiet ? 1 : 1.5;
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
    const mark = (x: number, y: number, r: number) => marks?.push({ x: x - r, y: y - r, w: 2 * r, h: 2 * r });
    switch (status) {
      case FlightStatus.Dropped:
        cross(ctx, ex, ey, 4.5);
        this.ghost(ex, ey, x1, y1, alpha);
        mark(ex, ey, 6);
        break;
      case FlightStatus.Duplicate:
        arrowHead(ctx, x1, y1, angle, !reply);
        arrowHead(ctx, x1 - 7 * Math.cos(angle), y1 - 7 * Math.sin(angle), angle, !reply);
        mark(x1 - 7 * Math.cos(angle), y1 - 7 * Math.sin(angle), 7);
        break;
      case FlightStatus.Delayed: {
        arrowHead(ctx, x1, y1, angle, !reply);
        // The clock sits on the middle of the part of the arrow in view.
        const lo = Math.max(x0, left);
        const hi = Math.min(x1, g.right);
        const f = x1 === x0 ? 0.5 : ((lo + hi) / 2 - x0) / (x1 - x0);
        clock(ctx, x0 + (x1 - x0) * f, y0 + (y1 - y0) * f, 5, p.bg);
        mark(x0 + (x1 - x0) * f, y0 + (y1 - y0) * f, 6);
        mark(x1 - 4 * Math.cos(angle), y1 - 4 * Math.sin(angle), 5);
        break;
      }
      case FlightStatus.Undelivered:
        arrowHead(ctx, x1, y1, angle, false);
        mark(x1 - 4 * Math.cos(angle), y1 - 4 * Math.sin(angle), 5);
        break;
      case FlightStatus.Delivered:
        arrowHead(ctx, x1, y1, angle, !reply);
        mark(x1 - 4 * Math.cos(angle), y1 - 4 * Math.sin(angle), 5);
        break;
    }
    // An arrow that leaves by the right edge is broken there: a gap with two
    // strokes, and a note of where and when it arrives.
    const exits = ex > g.right + 2 && x0 < g.right - MIN_ARROW_PX;
    if (exits) this.breakMark(g.right - 8, y0 + (ey - y0) * ((g.right - 8 - x0) / (ex - x0)), angle, color, p.bg);
    ctx.globalAlpha = 1;
    const name = msgName(d.msg(send));
    const outcome = reply ? messageOutcome(d, send) : null;
    // The switch's terminal push to the PSP reads apart from an answer to a poll.
    const notice = isNotification(d, send);
    const suffix = faultSuffix[status];
    // A lost message names where it was going: its cross can fall on a lane between the two. A message to
    // the client, which has no lane, says so, since its arrow ends at the top edge.
    const peer = d.peer(send);
    const to = peer === NodeID.NodeClient ? " to client" : lost ? ` to ${nodeName(peer)}` : "";
    const enters = x0 < left && x1 > left + MIN_ARROW_PX;
    const arrives = status === FlightStatus.Undelivered ? "never delivered" : formatTimeNs(m.timeOf(end));
    return {
      send,
      end,
      onChain,
      dest: exits ? `to ${nodeName(peer)}, ${arrives}` : null,
      full: notice ? `notify ${outcome ?? ""}${suffix}` : `${name}${outcome === null ? "" : ` ${outcome}`}${to}${suffix}`,
      short: notice ? `notify${suffix}` : `${name}${suffix}`,
      color: onChain ? p.text : status === FlightStatus.Delivered ? p.text : color,
      dim: alpha < 1,
      x0,
      y0,
      x1: ex,
      y1: ey,
      origin: enters ? `from ${nodeName(d.node(send))}, ${formatTimeNs(m.timeOf(send))}` : null,
    };
  }

  /** Two short strokes across an arrow with a gap between them: the arrow continues out of view. */
  private breakMark(x: number, y: number, angle: number, color: string, bg: string): void {
    const ctx = this.ctx;
    const nx = -Math.sin(angle);
    const ny = Math.cos(angle);
    const tx = Math.cos(angle);
    const ty = Math.sin(angle);
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.arc(x, y, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (const off of [-2.5, 2.5]) {
      const cx = x + tx * off;
      const cy = y + ty * off;
      ctx.moveTo(cx - nx * 5 - tx * 2, cy - ny * 5 - ty * 2);
      ctx.lineTo(cx + nx * 5 + tx * 2, cy + ny * 5 + ty * 2);
    }
    ctx.stroke();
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

  private placeArrowLabel(v: TimelineViewState, a: ArrowLabel, placer: LabelPlacer, avoid: Avoid, leaders: boolean): PlacedText | null {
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
        candidates.push({ x: cx + 16, y: cy - LABEL_H / 2, w, h: LABEL_H });
        candidates.push({ x: cx - w - 16, y: cy - LABEL_H / 2, w, h: LABEL_H });
        texts.push(text, text, text, text, text, text);
      }
    }
    const box = placer.placePreferring(candidates, (b) => avoid.onLine(b) || avoid.crossesArrow(b));
    if (box !== null) {
      const text = texts[candidates.indexOf(box)] ?? a.short;
      return { box, text, color: a.color, dim: a.dim, seq: 0, border: null, bold: true, size: ARROW_FONT };
    }
    if (!leaders) return null;
    // Further off, the short name with a thin leader to the middle of the arrow's part in view.
    const f = lo + (hi - lo) / 2;
    const cx = a.x0 + dx * f;
    const cy = a.y0 + (a.y1 - a.y0) * f;
    const w = this.textWidth(a.short, font) + 6;
    const far: Box[] = [];
    for (const dy of [-1, 1, -2, 2, -3, 3]) {
      for (const sx of [0, 0.6, -0.6, 1.2, -1.2]) far.push({ x: cx - w / 2 + sx * w, y: cy + dy * (LABEL_H + 10) - LABEL_H / 2, w, h: LABEL_H });
    }
    const off = placer.placePreferring(far, (b) => avoid.onLine(b) || avoid.crossesArrow(b));
    return off === null ? null : { box: off, text: a.short, color: a.color, dim: a.dim, seq: 0, border: null, bold: true, size: ARROW_FONT, leader: { x: cx, y: cy } };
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

  /** For an arrow broken at the right edge: where and when it arrives, beside the break. */
  private placeDest(v: TimelineViewState, a: ArrowLabel, placer: LabelPlacer, avoid: Avoid): PlacedText | null {
    if (a.dest === null) return null;
    const right = this.width - RIGHT_PAD;
    const dx = a.x1 - a.x0;
    const f = dx <= 0 ? 1 : (right - 8 - a.x0) / dx;
    const cy = a.y0 + (a.y1 - a.y0) * f;
    const w = this.textWidth(a.dest, `${CHIP_FONT}px ${v.palette.font}`) + 6;
    const x = right - 2 - w;
    const candidates = [
      { x, y: cy - LABEL_H - 5, w, h: LABEL_H },
      { x, y: cy + 5, w, h: LABEL_H },
      { x, y: cy - 2 * LABEL_H - 7, w, h: LABEL_H },
      { x, y: cy + LABEL_H + 7, w, h: LABEL_H },
    ];
    const box = placer.placePreferring(candidates, (b) => avoid.onLine(b) || avoid.crossesArrow(b));
    return box === null ? null : { box, text: a.dest, color: a.color, dim: a.dim, seq: 0, border: null, bold: false, size: CHIP_FONT };
  }

  /** Whether an event in view asks for a label of the given group (see placeEventTexts). */
  private wantsText(v: TimelineViewState, m: TimelineModel, s: number, o: Placing): boolean {
    const d = m.decoder;
    const kind = d.kind(s);
    if (kind === EventKind.EvViolation || o.which === "violation") return kind === EventKind.EvViolation && o.which === "violation";
    const fits = o.which === "states" ? kind === EventKind.EvTransition : kind === EventKind.EvTimer && deadlineTimers.has(d.result(s));
    if (!fits) return false;
    return o.mode !== "chain" || (v.chain?.has(s) ?? false);
  }

  /**
   * Places one group of event labels: the violation and state chips
   * ("states"), or deadline labels ("deadlines"), nearest the playhead first.
   * An event outside the window gets no label: the edge notes count it.
   */
  private placeEventTexts(g: Geometry, v: TimelineViewState, m: TimelineModel, events: readonly number[], o: Placing): PlacedText[] {
    const d = m.decoder;
    const p = v.palette;
    const out: PlacedText[] = [];
    const font = `600 10px ${p.font}`;
    const pos = Math.floor(v.position);
    const order = events.filter((s) => this.wantsText(v, m, s, o)).sort((a, b) => rank(d.kind(a)) - rank(d.kind(b)) || Math.abs(a - pos) - Math.abs(b - pos) || a - b);
    for (const s of order) {
      const kind = d.kind(s);
      const lane = this.lane(d.node(s));
      const x = this.x(g, m.timeOf(s));
      if (lane < 0 || x < g.gutter || x > g.right) continue;
      const y = this.laneY(g, lane);
      let text: string;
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
      } else {
        text = timerLabels[d.result(s)] ?? "deadline";
        color = p.textDim;
        // A deadline that fires again close by is already named: its clock glyph is enough.
        if (out.some((t) => t.text === text && Math.abs(t.box.x - x) < REPEAT_GAP_PX)) continue;
      }

      const w = this.textWidth(text, font) + (border === null ? 4 : 10);
      const rows = border === null ? [y + 8, y - 8 - CHIP_H, y + 10 + CHIP_H] : [y - 8 - CHIP_H, y + 8, y + 12, y - 10 - 2 * CHIP_H, y + 10 + CHIP_H, y - 12 - 3 * CHIP_H];
      const candidates: Box[] = [];
      for (const top of rows) {
        for (const left of [x - 5, x + 6, x - w - 6, x - w / 2]) candidates.push({ x: left, y: top, w, h: CHIP_H });
      }
      // Chips keep off arrows; the violation and deadline labels, which have no border, also keep off the
      // violation line.
      const soft = kind !== EventKind.EvTransition ? (b: Box) => o.avoid.onLine(b) || o.avoid.crossesArrow(b) : o.avoid.crossesArrow;
      const box = o.placer.placePreferring(candidates, soft);
      if (box !== null) out.push({ box, text, color, dim: this.alpha(v, s) < 1, seq: s, border, bold, size: CHIP_FONT });
      else o.missed.push(x);
    }
    return out;
  }

  /**
   * A label on an opaque pill of the background colour, so lines behind it
   * never cross its text. A state chip is tinted with its lane's colour and
   * outlined in it; a muted one (not yet reached, or off the chain) keeps
   * full opacity for contrast and shows its state with the dim text colour
   * and a fainter outline. A band's name is plain text.
   */
  private drawText(p: TimelinePalette, t: PlacedText): void {
    const ctx = this.ctx;
    const b = t.box;
    if (t.leader !== undefined) {
      const lx = Math.max(b.x + 4, Math.min(b.x + b.w - 4, t.leader.x));
      ctx.globalAlpha = 0.7;
      ctx.strokeStyle = t.color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(lx, t.leader.y < b.y ? b.y : b.y + b.h);
      ctx.lineTo(t.leader.x, t.leader.y);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    if (t.plain !== true) {

      ctx.fillStyle = p.bg;
      roundRect(ctx, b.x, b.y, b.w, b.h, 3);
      ctx.fill();
      if (t.border !== null) {
        if (t.seq > 0) {
          ctx.globalAlpha = t.dim ? 0.06 : 0.14;
          ctx.fillStyle = t.border;
          ctx.fill();
        }
        ctx.globalAlpha = t.dim ? 0.55 : 1;
        ctx.strokeStyle = t.border;
        ctx.lineWidth = t.bold && !t.dim ? 2 : 1;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
    }
    ctx.fillStyle = t.dim ? p.textDim : t.color;
    ctx.font = `${t.bold || t.border === null ? 600 : 500} ${t.size}px ${p.font}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(t.text, b.x + b.w / 2, b.y + b.h / 2 + 0.5);
    ctx.textAlign = "left";
  }

  /**
   * Draws each event's glyph and records its box in `marks`, so labels keep
   * off it. On a freeze-frame the payment's events off the chain are short
   * unlabelled ticks.
   */
  private drawEventGlyphs(g: Geometry, v: TimelineViewState, m: TimelineModel, events: readonly number[], mode: LabelMode, marks: Box[] | null): number {
    const ctx = this.ctx;
    const p = v.palette;
    const d = m.decoder;
    let count = 0;
    const mark = (x: number, y: number, w: number, h: number) => marks?.push({ x: x - w / 2, y: y - h / 2, w, h });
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
      const tick = mode === "chain" && kind !== EventKind.EvViolation && v.chain?.has(s) !== true;
      if (tick) {
        if (kind !== EventKind.EvSend && kind !== EventKind.EvDeliver) {
          ctx.globalAlpha = 0.6;
          ctx.fillStyle = p.textDim;
          ctx.fillRect(x - 0.75, y - 5, 1.5, 10);
          mark(x, y, 3, 10);
        }
      } else {
        this.glyph(g, v, kind, x, y, accent);
        mark(x, y, kind === EventKind.EvViolation ? 20 : kind === EventKind.EvCrash || kind === EventKind.EvRestart ? 3 : 12, kind === EventKind.EvCrash || kind === EventKind.EvRestart ? g.laneH - 6 : kind === EventKind.EvViolation ? 20 : 12);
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

  /** One event's glyph by its kind. */
  private glyph(g: Geometry, v: TimelineViewState, kind: number, x: number, y: number, accent: string): void {
    const ctx = this.ctx;
    const p = v.palette;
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
   * step's event, or, when steps crowd one place or sit on the violation's
   * diamond, on a callout row above the lane in numeric order, each tied to
   * its event by a leader line (layoutBadges). A badge whose event lies on a
   * message line of another step is moved off that line (moveOffLines), so
   * it never reads as part of a message it does not belong to.
   */
  private layoutSteps(g: Geometry, v: TimelineViewState, m: TimelineModel, geos: readonly FlightGeo[]): Badge[] {
    if (v.steps === null) return [];
    const d = m.decoder;
    const points: Badge[] = [];
    const diamonds: Box[] = [];
    const seqOf = new Map<number, number>();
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
      seqOf.set(n, seq);
      if (d.kind(seq) === EventKind.EvViolation) diamonds.push({ x: x - 9, y: y - 9, w: 18, h: 18 });
    }
    points.sort((a, b) => a.n - b.n);
    const laid = layoutBadges(points, BADGE_R, diamonds, g.gutter, g.right);
    const lines = geos.length <= SEGMENT_BUDGET ? geos : [];
    // A line that starts or ends at the badge's point meets it there; only a line passing through it misleads.
    const meets = (x: number, y: number, b: Box) => x >= b.x - 2 && x <= b.x + b.w + 2 && y >= b.y - 2 && y <= b.y + b.h + 2;
    const crossed = (b: Box, n: number) => {
      const seq = seqOf.get(n);
      return lines.some(
        (l) => m.flightSend[l.i] !== seq && m.flightEnd[l.i] !== seq && !meets(l.x0, l.y0, b) && !meets(l.x1, l.y1, b) && segmentHitsBox(l, b),
      );
    };

    return moveOffLines(laid, BADGE_R, crossed, { x: g.gutter, y: RULER, w: g.right - g.gutter, h: g.bottom - RULER });
  }

  /** Draws the step badges where layoutSteps put them. */
  private drawBadges(p: TimelinePalette, badges: readonly Badge[]): void {
    const ctx = this.ctx;
    this.badges = badges;
    // Leader lines first, from the badge's rim to its event, so badges sit on top of them.
    ctx.globalAlpha = 1;
    ctx.strokeStyle = p.highlight;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const b of badges) {
      if (b.ax === undefined || b.ay === undefined) continue;
      const len = Math.hypot(b.ax - b.x, b.ay - b.y);
      if (len <= BADGE_R) continue;
      ctx.moveTo(b.x + ((b.ax - b.x) * BADGE_R) / len, b.y + ((b.ay - b.y) * BADGE_R) / len);
      ctx.lineTo(b.ax, b.ay);
    }
    ctx.stroke();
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
  readonly before: number;
  readonly after: number;
}

/** An off-screen canvas for a scene layer, or null outside a browser. */
export function offscreenLayer(): CanvasRenderingContext2D | null {
  if (typeof document === "undefined") return null;
  return document.createElement("canvas").getContext("2d");
}

/**
 * Whether two views draw the same scene: everything but the playhead's
 * position between two events, the messages in flight, and the ruler.
 * Events are dimmed by whether the playhead has passed them, which changes
 * only when it crosses a whole event.
 */
function sameScene(a: TimelineViewState, b: TimelineViewState): boolean {
  return (
    Math.floor(a.position) === Math.floor(b.position) &&
    a.t0 === b.t0 &&
    a.nsPerPx === b.nsPerPx &&
    a.lanes === b.lanes &&
    a.selectedTxn === b.selectedTxn &&
    a.paymentEvents === b.paymentEvents &&
    a.allTraffic === b.allTraffic &&
    a.focus === b.focus &&
    a.chain === b.chain &&
    a.steps === b.steps &&
    a.palette === b.palette
  );
}

/** The part of a step badge other labels keep clear of. */
function badgeBox(b: Badge): Box {
  const inset = BADGE_R - 2;
  return { x: b.x - inset, y: b.y - inset, w: 2 * inset, h: 2 * inset };
}

/**
 * Arrows with the same label whose middles lie within REPEAT_GAP_PX of each
 * other share one label with a count ("x3"), kept on the member nearest the
 * playhead (`dist`). Arrows outside the plot (`mid` null) are kept as they are.
 */
function collapseRepeats(arrows: readonly ArrowLabel[], mid: (a: ArrowLabel) => number | null, dist: (a: ArrowLabel) => number): ArrowLabel[] {
  const groups = new Map<string, { a: ArrowLabel; x: number }[]>();
  const out: ArrowLabel[] = [];
  for (const a of arrows) {
    const x = mid(a);
    if (x === null) {
      out.push(a);
      continue;
    }
    const list = groups.get(a.full) ?? [];
    list.push({ a, x });
    groups.set(a.full, list);
  }
  for (const list of groups.values()) {
    list.sort((p, q) => p.x - q.x);
    let run: ArrowLabel[] = [];
    let lastX = -Infinity;
    const flush = () => {
      const keep = run.reduce<ArrowLabel | null>((best, a) => (best === null || dist(a) < dist(best) ? a : best), null);
      if (keep !== null) out.push(run.length === 1 ? keep : { ...keep, full: `${keep.full} x${String(run.length)}`, short: `${keep.short} x${String(run.length)}` });
      run = [];
    };
    for (const { a, x } of list) {
      if (x - lastX > REPEAT_GAP_PX) flush();
      run.push(a);
      lastX = x;
    }
    flush();
  }
  return out;
}

function eventsWord(n: number): string {
  return n === 1 ? "event" : "events";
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
