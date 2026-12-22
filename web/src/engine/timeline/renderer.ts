import { EventKind, FlagAsymmetric, NodeID } from "../../gen/constants.ts";
import type { TrafficText } from "../payment/traffic.ts";
import type { Aspect } from "../payment/types.ts";
import { nodeName } from "../model/ids.ts";
import { finestStep, formatAxisPoint, formatAxisSpan, formatAxisTime, formatSpans, timeTicks, unitSuffix, type Tick } from "./axis.ts";
import { BADGE_GAP, BADGE_LEADER_MAX, FAN_SPAN, LabelPlacer, diamondDistance, nearDisc, type Diamond, type Disc, boxToSegment, boxToSegmentLength, clampInto, entersBand, nearestOnBox, nearestOnSegment, layoutBadges, moveOffLines, segmentHitsBox, segmentsCross, withoutOverlaps, type Badge, type Segment } from "./labels.ts";
import { overlaps, type Box } from "../geometry.ts";
import { CLIENT_LANE, FlightStatus, type Band, type Lane, type TimelineModel } from "./model.ts";
import { TimeWarp, type AxisBreak } from "./warp.ts";
import { NARROW, RIGHT_PAD, gutterFor, plotWidthFor } from "./plotGeometry.ts";

export { gutterFor, plotWidthFor };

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
  /** Dark outline around the causal chain's arrows and the step badges, so the highlight reads on either theme. */
  readonly halo: string;
  /** Text on a step badge. */
  readonly onHighlight: string;
  readonly playhead: string;
  readonly partition: string;
  readonly crash: string;
  /** A lane's nameplate behind its name in the gutter, as the yard's stations carry them. */
  readonly plate: string;
  /** A lane's line, drawn as the yard's track. */
  readonly track: string;
  /**
   * The yard's signal colours by aspect. A state's chip and dot, and a delivered reply, show their outcome in them,
   * as the yard's signals and the departure board do; with no aspect a mark keeps its lane's or its fate's colour.
   */
  readonly aspects: Readonly<Record<Aspect, string>>;
  readonly font: string;
}

/**
 * The shapes of one drawn frame that the layout rules are about, in CSS pixels of the canvas (layoutProbe). The
 * end-to-end tests read it from a build made with VITE_LAYOUT_PROBE=1 (Timeline), to check in the browser what the
 * unit tests check over a recording context.
 */
export interface LayoutProbe {
  readonly size: { readonly width: number; readonly height: number; readonly dpr: number };
  readonly badges: readonly { readonly n: number; readonly x: number; readonly y: number; readonly r: number }[];
  /** Each arrow's last HEAD_ZONE_PX, from the tip (x0, y0) back, with the head's half-width. */
  readonly heads: readonly { readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number; readonly half: number }[];
  /** The violation's diamonds (half-diagonal r), with the outer radius of the focus ring around one, or 0. */
  readonly violations: readonly { readonly x: number; readonly y: number; readonly r: number; readonly ring: number }[];
  /** The playhead's line and the violation's, at x, with their half-widths. */
  readonly lines: readonly { readonly x: number; readonly half: number }[];
  readonly clocks: readonly { readonly x: number; readonly y: number; readonly r: number }[];
  readonly labels: readonly { readonly text: string; readonly box: Box }[];
}

export interface TimelineViewState {
  /** Fractional playhead in events. */
  readonly position: number;
  /** Virtual time at the playhead. */
  readonly playheadNs: number;
  /** Axis position (TimeWarp) at the left edge of the plot, and axis nanoseconds per CSS pixel. */
  readonly t0: number;
  readonly nsPerPx: number;
  /** The time axis with its breaks; linear when absent. */
  readonly warp?: TimeWarp;
  readonly lanes: readonly Lane[];
  readonly selectedTxn: bigint | null;
  /** The selected payment's events in seq order (TraceIndex.eventsOf), or null without one. */
  readonly paymentEvents: readonly number[] | null;
  /**
   * The part of a busy payment the view is fitted to, by its first and last
   * event (paymentFit), or null for all of it. The payment's events outside
   * it are not drawn, even where the view's margins reach them, and the edge
   * notes count them.
   */
  readonly window?: { readonly first: number; readonly last: number } | null;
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
  /**
   * The playback controller's fractional playhead (PlaybackFrame.position), at or past `position`: a message in
   * flight is drawn where its arrow is at the time between the events either side of it, so while playing it moves
   * along its arrow from one event to the next. `position` when absent. Only the messages in flight read it.
   */
  readonly moving?: number;
  /**
   * The event of the story step the caption narrates, or null: its arrow's label is placed first, with those of the
   * payment's messages in flight.
   */
  readonly narrated?: number | null;
  /** The names of the traffic drawn: the selected payment's from its shared model (RunTraffic). */
  readonly traffic: TrafficText;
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

const RULER = 32;
/** Text widths kept before the cache starts again. */
const WIDTH_CACHE = 4000;
/** More than any timer kind's number, so a node and a timer kind make one key. */
const TIMER_KINDS = 256;
/** Height of the ruler's lower row, which holds the tick labels; the playhead's time sits above it. */
const TICK_ROW = 14;
/** Shortest drawn arrow, so a message lost the instant it was sent still points somewhere. */
const MIN_ARROW_PX = 18;
/** How far inside the plot an arrow that leaves or enters the window ends, so its break mark is whole. */
const EDGE_INSET_PX = 8;
/** The shortest stub of an arrow cut by the window's edge. */
const MIN_STUB_PX = 6;
/** Background events beyond this many in view are drawn as a density strip instead. */
const BACKGROUND_BUDGET = 6000;
/** Arrow labels are attempted for at most this many flights per frame. */
const LABEL_BUDGET = 240;
const CHIP_H = 16;
const LABEL_H = 15;
/** The row under the lanes that holds the notes about the window: events beyond its edges, labels left out. */
const NOTE_H = LABEL_H + 6;
/** The least gap between two notes of the note row. */
const NOTE_GAP_PX = 8;
const FUTURE_ALPHA = 0.3;
/**
 * The other payments' messages and events behind the selected payment: one neutral hue, 1 px, 40% opaque, so the
 * selected payment, drawn as in focus mode, reads first, and the others still read as traffic.
 */
const BACKGROUND_ALPHA = 0.4;
const BACKGROUND_WIDTH = 1;
/** On a phone the other payments' messages are ticks this long at each end, not whole lines. */
const OTHERS_TICK_PX = 6;
/** The most arrowheads drawn on the other payments' messages in one frame. */
const BACKGROUND_HEADS = 2000;
/** Labels avoid crossing arrows only while at most this many arrows are in view. */
const SEGMENT_BUDGET = 300;
/** Radius of a freeze-frame step badge. */
const BADGE_R = 8;
/** The end of an arrow that labels, chips and step badges keep off: its last 12 px, the arrowhead and the line into it. */
const HEAD_ZONE_PX = 12;
/** That end is blocked in boxes HEAD_HALF_PX either side of points HEAD_STEP_PX apart along it, with the placer's 2 px gap: the head is 3.3 px either side of the line. */
const HEAD_STEP_PX = 3;
const HEAD_HALF_PX = 3;
/** An in-flight dot's radius with its halo. */
const DOT_OUTER_PX = 6;
/** Half-diagonal of the violation's diamond. */
const VIOLATION_R = 9;
/** The ring around the focused event: its radius and stroke. Around the violation it reaches 10 px from the centre. */
const FOCUS_RING_R = 9;
const FOCUS_RING_W = 2;
/** The count a label of a burst of retries ends with ("Credit to bank2 ×2"). */
const BURST_COUNT = / ×\d+$/;
/** A clock's radius with half its 1.5 px stroke. */
const CLOCK_OUTER_PX = 5.75;
/** A clock's or a cross's outer radius as drawn, which step badges keep BADGE_GAP from. */
const FAULT_MARK_R = 6;
/** Half the width of the playhead's line (1 px, drawn on the pixel grid) and the violation's (2 px), either side of its x. */
const VLINE_HALF_PX = 1.5;
/** Height of one tooth of an axis break's zigzag edge, and how far a tooth reaches either side of its edge's line. */
const ZIGZAG = 6;
const ZIGZAG_HALF = 3;
/** The dash of an arrow across an axis break. */
const ACROSS_DASH = [4, 3];
/** An arrow passing a lane it does not touch leaves this much of a gap either side of the lane's line. */
const LANE_GAP_PX = 7;
/** How far a delayed message's clock sits from its sender along the arrow. */
const CLOCK_PX = 22;
const TICK_GAP_PX = 120;
/** Tick labels keep this far from an axis break's zigzag. */
const BREAK_CLEAR_PX = 4;
/** A tick's label keeps this far from the playhead's time and from a break's zigzag. */
const TICK_CLEAR_PX = 4;
/** The least gap between a tick number and the playhead's time, so "0.14" never touches "0.145 s". */
const HEAD_CLEAR_PX = 8;
/** About the width of a tick's label (\"0.125\"). */
const TICK_LABEL_PX = 28;
/** A stretch of the axis shorter than this is one instant (allotWidths): it gets no ticks. */
const INSTANT_NS = 50_000;
/** The most decimals a tick label carries, in the run's unit. */
const MAX_DECIMALS = 5;
/** The ruler aims for this many ticks, shared among its stretches by width. */
const MIN_TICKS = 5;
/** The fewest ticks the ruler plans when its stretches have room for them: one more than it keeps, as the playhead's time may hide one. */
const RULER_TICKS = 4;
/** The closest two ticks may come: a number of five characters ("0.045", 30 px at 10 px) and a gap. */
const TICK_NARROW_PX = 38;
/** On a desktop, the closest two round ticks of one stretch may come, so a ruler never reads as a row of numbers. */
const TICK_SPREAD_PX = 64;
/** The least distance between two ticks of the ruler, centre to centre: a short number and a gap. */
const TICK_APART_PX = 32;
/** The least gap between two tick numbers. */
const TICK_LABEL_GAP_PX = 8;
/** Arrows without room for a label, closer than this many pixels, share one hidden-labels note. */
const SUMMARY_GAP_PX = 48;
/** Two hidden-labels notes whose groups are closer than this would abut: they are one note. */
const SUMMARY_MERGE_PX = 120;
/** Two hidden-labels notes placed closer than this, along the row (either row), are one note. */
const SUMMARY_APART_PX = 24;
/** How far, in its own widths, a break's note may move along the row from under its break. */
const BREAK_NOTE_REACH = 2.5;
/** Arrows with the same label closer than this many pixels share one label with a count. */
const REPEAT_GAP_PX = 220;
/** Identical retries whose sends (or firings) follow each other within this many pixels are one burst. */
const RETRY_BURST_PX = 40;
/** A chip's leader stops this far from the centre of its event's dot. */
const CHIP_DOT_CLEAR = 5;
/** Up to this many arrows in view, crowded arrow labels are given their places first in a few more layouts. */
const FEW_ARROWS = 40;
/** With few arrows, how many more times the labels are laid out to give crowded arrow labels room. */
const RELAYOUTS = 3;
/** What an arrow left without a label costs a layout, against a chip or deadline left out (1). */
const ARROW_COST = 4;
/** The longest leader line from a label to its arrow. */
const LEADER_MAX_PX = 24;
/** How far beyond its arrow's ends in x a label may reach and still lie along the arrow. */
const SPAN_SLACK_PX = 12;
/** Width of a column of the index of arrows that labels keep off. */
const OBSTACLE_COLUMN_PX = 32;
/** How far from an arrow's ends its leader may meet it. */
const LEADER_END_PX = 6;
/** How far a label set off its arrow may reach past the edge of its lane, into the next (leaderSpots). */
const LANE_OVERHANG_PX = 3;
/** The shortest part of an arrow before its first break that its label keeps to. */
const NEAR_PART_PX = 48;
/** The longest part of an arrow, from its sender (or the window's edge), that its label keeps to (rule 2). */
export const NEAR_REACH_PX = 160;
/** Lane roles shortened when the full text does not fit the gutter. */
const SHORT_ROLES: Readonly<Record<string, string>> = {
  "payer and payee bank": "both",
  "payer PSP": "PSP",
  "other payments": "others",
};
/**
 * Lane roles on a phone, at most six characters, so the role keeps its line under the lane's name in a gutter that
 * leaves the plot 270 px. The PSP acts for the payer.
 */
const PHONE_ROLES: Readonly<Record<string, string>> = {
  "payer app": "app",
  "payer PSP": "payer",
  "payer bank": "payer",
  "payee bank": "payee",
  "payer and payee bank": "both",
  "other payments": "others",
};
/** The smallest text on the timeline: chips, notes, lane roles, the axis title. */
const SMALL_FONT = 11;

/**
 * The top of the first node lane and the height of each, under the ruler and the client's lane. On a desktop the
 * client's lane is as high as the others, so the lanes read as one even grid and a reply to the client has room for
 * its label there; on a phone it keeps 24 px, as the canvas is too short to give a
 * lane with no events of its own a full share.
 */
/** The height of a freeze-frame's lane without a chain event: a named row. */
export const THIN_ROW_PX = 20;

/** Every lane's extent with even rows (lanesFor), the client's first. */
function evenRows(width: number, bottom: number, lanes: number): Extent[] {
  const { top, laneH } = lanesFor(width, bottom, lanes);
  const out: Extent[] = [{ top: RULER, bottom: top }];
  for (let i = 0; i < lanes; i++) out.push({ top: top + laneH * i, bottom: top + laneH * (i + 1) });
  return out;
}

export function lanesFor(width: number, bottom: number, lanes: number): { top: number; laneH: number } {
  if (width < NARROW) {
    const top = RULER + NARROW_CLIENT_H;
    return { top, laneH: (bottom - top) / Math.max(1, lanes) };
  }
  const laneH = (bottom - RULER) / (Math.max(1, lanes) + 1);
  return { top: RULER + laneH, laneH };
}

/** Height of the client's lane on a phone. */
const NARROW_CLIENT_H = 24;

/**
 * Height of the note row under the lanes for a canvas width: none on a
 * phone, whose canvas draws no notes (compactLabels).
 */
export function noteHeightFor(width: number): number {
  return width < NARROW ? 0 : NOTE_H;
}

/** The y of each row of the note row's labels, under the lanes at `bottom`. */
function noteRows(bottom: number, height: number): number[] {
  const out: number[] = [];
  for (let y = bottom + 3; y + LABEL_H <= height; y += NOTE_H) out.push(y);
  return out;
}

interface Geometry {
  readonly gutter: number;
  /** Top of the first lane, under the ruler and the client lane. */
  readonly top: number;
  readonly warp: TimeWarp;
  readonly right: number;
  /** Bottom of the lanes; the note row lies below it. */
  readonly bottom: number;
  readonly laneH: number;
  /**
   * Each lane's extent, the client's first (index 0 for lane -1). Even rows of laneH, but in a freeze-frame a lane
   * without a chain event is a thin named row of THIN_ROW_PX and the others share the rest.
   */
  readonly rows: readonly Extent[];
  readonly t0: number;
  readonly nsPerPx: number;
  /** Seq range whose times fall in the window, with a little slack. */
  readonly from: number;
  readonly to: number;
  /** Time of the run's last event: the ruler and the playhead use one unit for the whole run. */
  readonly runEnd: number;
}

interface FlightGeo extends Segment {
  readonly i: number;
  /** Lanes of the sender and the receiver; -1 is the client lane. */
  readonly a: number;
  readonly b: number;
  /** The message is delivered after the window's right edge, or was sent before its left edge: its line ends there. */
  readonly leaves: boolean;
  readonly arrives: boolean;
}

/** A vertical extent of the plot. */
interface Extent {
  readonly top: number;
  readonly bottom: number;
}

/**
 * A drawn part of a message's arrow, in canvas pixels. An arrow is one piece,
 * or, when it crosses an axis break, a stub leaving its sender and a stub
 * reaching its receiver.
 */
interface Piece extends Segment {
  /** Seqs of the message's send and of its delivery or drop. */
  readonly send: number;
  readonly end: number;
}

interface ArrowLabel {
  readonly send: number;
  /** Seq of the delivery or drop, or length + 1 when neither was recorded. */
  readonly end: number;
  /** On the highlighted causal chain. */
  readonly onChain: boolean;
  readonly full: string;
  readonly short: string;
  /** The message's name and its fault ("CancelReply (delayed)"), where the short form finds no room. */
  readonly faulted: string;
  /** The message's name alone, last. */
  readonly bare: string;
  readonly color: string;
  /** Not yet reached by the playhead, or off the causal chain: drawn muted. */
  readonly dim: boolean;
  /** The part of the arrow its label goes beside: the first part in view, near the sender. */
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  /** The parts of the arrow drawn. */
  readonly pieces: readonly Piece[];
  /** The lanes of the sender and the receiver: labels stay inside them. */
  readonly bands: readonly Extent[];
  /** Where and when the start of an arrow broken before it was sent, and the broken end of its arriving part. */
  readonly origin: string | null;
  readonly originAt: { readonly x: number; readonly y: number } | null;
  /** Where and when an arrow broken before its end arrives, and the broken end of its leaving part. */
  readonly dest: string | null;
  readonly destAt: { readonly x: number; readonly y: number } | null;
  /** What the notes at the broken ends stand for, in full, for their tooltips. */
  readonly originTip: string;
  readonly destTip: string;
}

interface PlacedText {
  readonly box: Box;
  readonly text: string;
  readonly color: string;
  /** Muted: dim text colour and a dashed border, at full opacity so it stays legible. */
  readonly dim: boolean;
  readonly seq: number;
  /** For a label of a message (its name, or a note at a broken end), the seq of its send. */
  readonly flight?: number;
  readonly border: string | null;
  readonly bold: boolean;
  readonly size: number;
  /** Text alone, without a pill: the name of a band. */
  readonly plain?: boolean;
  /** A note at an arrow's end cut by the window's edge: the message, where its other end is, and when. */
  readonly edge?: boolean;
  /** An edge note in the row under the lanes, with no room beside its arrow. */
  readonly row?: boolean;
  /** A timer's label: italic, with the clock glyph on its pill. */
  readonly timer?: boolean;
  /** A break's note, in the row under the lanes: how much time the break cuts, and what. */
  readonly breakNote?: boolean;
  /** The point a label placed away from its arrow points at. */
  readonly leader?: { readonly x: number; readonly y: number };
  /** For a note (in the row under the lanes, at an arrow's cut end, or a band's name): what it stands for, in full. */
  readonly tip?: string;
}

/** Obstacles a label must not sit on: arrows, the violation lines, and axis breaks. */
interface Avoid {
  /**
   * Whether a box crosses an arrow in view; the pieces of message `own` (a
   * send seq) do not count, nor do arrows that start or end at `at` (a
   * chip's event).
   */
  readonly crossesArrow: (b: Box, own?: number, at?: { readonly x: number; readonly y: number }) => boolean;
  /** Whether a line (a leader) crosses an arrow other than message `own`'s. */
  readonly lineCrosses: (s: Segment, own: number) => boolean;
  readonly onLine: (b: Box) => boolean;
  /** On the violation's line only. */
  readonly onViolation: (b: Box) => boolean;
  /** Within BREAK_CLEAR_PX of an axis break's zigzag edges. */
  readonly onBreak: (b: Box) => boolean;
  /** Over a node-down band that none of the arrow parts `own` enters. */
  readonly foreignBand: (b: Box, own: readonly Segment[]) => boolean;
}

/** A place for an arrow's label, clear of the other arrows: its box, its text, and the point its leader meets the arrow at. */
/** A label left out for want of room: the x of its event or arrow, and its text, for the hidden-labels note. */
/** A message's stroke: its colour, its width in CSS pixels, and its opacity. */
export interface Stroke {
  readonly color: string;
  readonly width: number;
  readonly alpha: number;
}

interface Missed {
  readonly x: number;
  readonly name: string;
}

interface Spot {
  readonly box: Box;
  readonly text: string;
  readonly leader?: { readonly x: number; readonly y: number };
}

/** The places for labels worked out for one scene, by the scene's key (CanvasTimelineRenderer.spotMemos). */
interface SpotMemo {
  /** Two hashes of what the places depend on (spotKey). */
  readonly key: number;
  readonly key2: number;
  readonly memo: Map<string, Iterable<Spot>>;
  readonly chips: Map<string, ChipPlaces>;
}

/** How many scenes' label places are kept: a view and the one drawn between two of its frames, and a few more. */
const SPOT_MEMOS = 4;

/** Which labels a frame asks for (CanvasTimelineRenderer.labelMode). */
type LabelMode = "all" | "chain";

/** The state shared by the label passes of one frame. */
interface Placing {
  readonly placer: LabelPlacer;
  readonly avoid: Avoid;
  /** x of each label that found no room, for the hidden-labels notes. */
  /** Labels that found no room: where their event or arrow is, and what they would have read. */
  readonly missed: Missed[];
  readonly mode: LabelMode;
  /** Event labels: state chips and the violation, or timers. */
  readonly which: "violation" | "states" | "timers";
  /** Places for each arrow's label clear of the arrows, shared by the layouts of one frame. */
  readonly memo: Map<string, Iterable<Spot>>;
  /** State chips with no room over their dots, placed off them with a leader once the arrows have their labels. */
  readonly later: (() => PlacedText | null)[];
  /** Notes at arrows' broken ends with no room in the arrows' lanes: they go to the row under the lanes. */
  readonly rowNotes: RowNote[];
  /** Arrows whose end note is placed already: one with no room for its label beside it is named by the note. */
  readonly noted: Set<number>;
  /**
   * The playhead's line as blocked in `placer`: an arrow's label with no room clear of it, beside its arrow, in its
   * segment and from its start, sits over the line rather than go unlabelled.
   */
  readonly head: Box | null;
}

/**
 * A list worked out only as far as it is read, and kept for the next
 * reader: each source gives its candidates, best first, and the test that
 * keeps a candidate (as what it gives) or drops it (null). The sources are
 * read in turn, the next only once those before it run out. Label places
 * are searched this way: the first that fits is often near the front.
 */
class LazyList<C, T> implements Iterable<T> {
  private readonly items: T[] = [];
  private readonly sources: readonly (() => LazySource<C, T>)[];
  private source = 0;
  private current: LazySource<C, T> | null = null;
  private next = 0;

  constructor(sources: readonly (() => LazySource<C, T>)[]) {
    this.sources = sources;
  }

  /** Works out items until there are more than i, or none are left: the item at i, or undefined. */
  private at(i: number): T | undefined {
    while (this.items.length <= i) {
      if (this.current === null || this.next >= this.current.candidates.length) {
        const make = this.sources[this.source];
        if (make === undefined) return undefined;
        this.source++;
        this.current = make();
        this.next = 0;
        continue;
      }
      const c = this.current.candidates[this.next++];
      const kept = c === undefined ? null : this.current.keep(c);
      if (kept !== null) this.items.push(kept);
    }
    return this.items[i];
  }

  *[Symbol.iterator](): Iterator<T> {
    for (let i = 0; ; i++) {
      const s = this.at(i);
      if (s === undefined) return;
      yield s;
    }
  }
}

/** One source of a LazyList: candidates, best first, and the test that keeps one. */
interface LazySource<C, T> {
  readonly candidates: readonly C[];
  readonly keep: (c: C) => T | null;
}

/**
 * The places for a state chip of width w off its dot `at` (chipLeaderSpot),
 * nearest first: its middle in its lane's band, inside [left, right], and
 * between just clear of the dot and a leader's reach from it.
 */
function chipSpotsAround(at: { readonly x: number; readonly y: number }, w: number, band: Extent, left: number, right: number): ChipSpots {
  const spots: { box: Box; d: number }[] = [];
  // Its middle in its lane, as a chip over its dot.
  for (let y = band.top - CHIP_H / 2 + 1; y + CHIP_H / 2 <= band.bottom - 1; y += 3) {
    for (let x = at.x - w - LEADER_MAX_PX; x <= at.x + LEADER_MAX_PX; x += 4) {
      const bx = clampInto(x, w, left, right);
      // The distance from the dot to the box (nearestOnBox), without building the point.
      const d = Math.hypot(Math.max(bx, Math.min(bx + w, at.x)) - at.x, Math.max(y, Math.min(y + CHIP_H, at.y)) - at.y);
      if (d > CHIP_DOT_CLEAR + 2 && d <= LEADER_MAX_PX + CHIP_DOT_CLEAR) spots.push({ box: { x: bx, y, w, h: CHIP_H }, d });
    }
  }
  spots.sort((a, b) => a.d - b.d);
  if (spots.length === 0) return { spots, area: { x: 0, y: 0, w: 0, h: 0 } };
  // The box that holds them all.
  const x0 = Math.min(...spots.map((p) => p.box.x));
  const y0 = Math.min(...spots.map((p) => p.box.y));
  const x1 = Math.max(...spots.map((p) => p.box.x + p.box.w));
  const y1 = Math.max(...spots.map((p) => p.box.y + p.box.h));
  return { spots, area: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } };
}

/** The places around a state chip's dot, nearest first, and the box that holds them. */
interface ChipSpots {
  readonly spots: readonly { readonly box: Box; readonly d: number }[];
  readonly area: Box;
}

/**
 * The places around a state chip's dot (ChipSpots), and for each one
 * tested so far its leader when it is clear of the arrows and breaks, or
 * null when it is not.
 */
interface ChipPlaces extends ChipSpots {
  readonly clear: ({ readonly x: number; readonly y: number } | null | undefined)[];
}

/** A note at an arrow's broken end that goes to the row under the lanes: its text, and the x of the end. */
interface RowNote {
  readonly a: ArrowLabel;
  readonly text: string;
  readonly x: number;
  readonly leaving: boolean;
}

/** A node-down or partition band in view. */
interface BandView {
  readonly x0: number;
  readonly x1: number;
  readonly top: number;
  readonly h: number;
  readonly label: string;
  /** Its name alone ("switch down"), and what it stands for, in full, for its tooltip. */
  readonly name: string;
  readonly tip: string;
  /** For a node-down band, the canvas x of the crash, and of the restart when the node came back in the run. */
  readonly crash?: number;
  readonly restart?: number;
}

const ARROW_FONT = 11;
/** The room a timer's clock takes before its name on its label. */
const TIMER_GLYPH_PX = 9;
/** How far back along its arrow from the broken end a note may sit. */
const END_NOTE_REACH_PX = 240;
/** Room either side of an arrow label's text on its pill, together: 2 px a side, so a label fits a short arrow. */
const ARROW_PILL_PAD = 4;
/** An arrow that starts or ends this close to a chip's event belongs to it, so the chip may touch it. */
const CHIP_REACH_PX = 6;
const CHIP_FONT = SMALL_FONT;



const faultSuffix: Readonly<Record<FlightStatus, string>> = {
  [FlightStatus.Delivered]: "",
  [FlightStatus.Dropped]: " (lost)",
  [FlightStatus.Duplicate]: " (dup)",
  [FlightStatus.Delayed]: " (delayed)",
  [FlightStatus.Undelivered]: " (not delivered)",
};
/** A held message that arrived after one sent later on its link: one word for it in every view, as in Car.reordered. */
const REORDERED_SUFFIX = " (reordered)";

/**
 * Canvas 2D swimlane renderer over a linear time axis. It draws only the
 * visible window: the window's seq range comes from a binary search over
 * event times, flights from the model's window query, and the selected
 * payment's flights from a per-payment list. There is no DOM node per event.
 */
export class CanvasTimelineRenderer implements TimelineRenderer {
  /** The context being drawn on: the visible canvas, or the scene's layer. */
  private ctx: CanvasRenderingContext2D;
  private readonly main: CanvasRenderingContext2D;
  /**
   * An off-screen layer (offscreenLayer) holding the scene: everything a
   * frame draws but the messages in flight, which is the same until the
   * playhead reaches another event or the view changes. A frame of the same
   * scene copies it and draws the moving messages over it, with no layout
   * and nothing allocated. Without a layer every frame draws everything.
   */
  private readonly layer: CanvasRenderingContext2D | null;
  /** What the scene on the layer was drawn for (null when there is none), its geometry, and what it reported. */
  private readonly scene = new SceneKey();
  private sceneGeometry: Geometry | null = null;
  private stats: RenderStats = NO_STATS;
  private model: TimelineModel | null = null;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private readonly laneOfNode = new Int8Array(256).fill(-1);
  /** Measured text widths, by font and then by text, so a lookup builds no key. */
  private readonly widths = new Map<string, Map<string, number>>();
  private widthCount = 0;
  /** The names and tooltips of the model's node-down and partition bands, built once per model (bandsInView). */
  private bandTexts = new Map<Band, BandText>();
  /** Chips drawn in the last frame, so a click on one picks its event. */
  private chips: PlacedText[] = [];
  /** The other payments' messages drawn behind the selected one in this frame, for the note that counts them. */
  private others: { messages: number; payments: number } | null = null;
  /** The other payments' arrowheads of the last draw, three numbers each (drawBackground). */
  private readonly headPool = new Float64Array(3 * BACKGROUND_HEADS);
  /** Marks of the payments counted in a draw, by paymentOf: a payment is counted once when it holds the draw's stamp. */
  private paymentSeen = new Int32Array(0);
  private paymentStamp = 0;
  /** Freeze-frame step badges drawn in the last frame. */
  private badges: readonly Badge[] = [];
  /** The arrows' ends drawn in this frame (HEAD_ZONE_PX each, from the tip back), which step badges keep off. */
  private heads: Segment[] = [];
  /** Flights of the last scene, for the in-flight dots. */
  private flights: readonly number[] = [];
  private tickCache: {
    t0: number;
    nsPerPx: number;
    gutter: number;
    right: number;
    warp: TimeWarp;
    runEnd: number;
    events: readonly number[] | null;
    chain: ReadonlySet<number> | null;
    ticks: readonly RulerTick[];
  } | null = null;
  /** Tick labels drawn on the ruler in the last frame. */
  private tickTexts: readonly string[] = [];
  private tickPlaces: readonly { readonly label: string; readonly box: Box; readonly ns: number; readonly exact: boolean }[] = [];
  private headBox: Box | null = null;
  /** Members of each burst of retries drawn as one (retryBursts), by the seq of the one drawn. */
  private repeats: ReadonlyMap<number, number> = new Map();
  private folded = 0;
  /** The violation diamonds drawn in this frame, drawn again over the step badges. */
  private diamonds: { readonly x: number; readonly y: number }[] = [];
  /** The centres of the rings drawn around the focused event in this frame. */
  private rings: { readonly x: number; readonly y: number }[] = [];
  /** The clocks drawn in this frame: timers' and delayed messages'. */
  private clocks: { readonly x: number; readonly y: number }[] = [];
  /** The x of the playhead's line drawn in this frame, or null when it is off the plot. */
  private headLineX: number | null = null;
  private tickUnderHead = 0;
  /** Lost and delayed messages' glyphs drawn in the last frame, at their centres. */
  private faultMarks: { readonly send: number; readonly x: number; readonly y: number }[] = [];
  /** The drawn parts of the arrows of the last frame. */
  private pieces: readonly Piece[] = [];
  /**
   * The places clear of arrows and lines for each arrow's label, and the
   * places around each state chip's dot (chipLeaderSpot), for the last few
   * scenes drawn, newest first: kept while what they depend on (the arrows,
   * the glyphs, the breaks, the size) stays the same. Playback moves only
   * the playhead, so its frames reuse them, and so does a view drawn again
   * after another (a payment with and without the other traffic).
   */
  private spotMemos: SpotMemo[] = [];
  private readonly spotHash = new Hash2();
  /** The places around each state chip's dot of the scene being drawn (spotMemos). */
  private chipSpots = new Map<string, ChipPlaces>();
  /** The axis breaks drawn in the last frame, by canvas x. */
  private breakSpans: readonly { readonly x0: number; readonly x1: number }[] = [];
  /** Boxes of the glyphs of the last frame (events, arrowheads, crosses, clocks), which no label covers. */
  private glyphBoxes: readonly Box[] = [];
  /** The in-flight dots of the last frame, by the message's send: the first `dotCount` of a pool kept from frame to frame. */
  private readonly dots: { send: number; x: number; y: number }[] = [];
  private dotCount = 0;
  /** Messages in flight at the last frame's playhead, drawn or under a label. */
  private flyingCount = 0;
  /** The geometry of one message, filled again for each message in flight. */
  private readonly flightGeo: MutableFlightGeo = { x0: 0, y0: 0, x1: 0, y1: 0, a: 0, b: 0, leaves: false, arrives: false };
  /** The node-down bands of the last frame, which labels of other arrows keep out of. */
  private strokeOf = new Map<number, Stroke>();
  /** The lanes' extents in the last frame (Geometry.rows), for laneAt and laneCentre. */
  private lastRows: readonly Extent[] = [];
  private bgStroke: Stroke | null = null;
  private downBoxes: readonly Box[] = [];
  /** The crash and restart marks at the edges of the node-down bands of the last frame. */
  private bandEdges: readonly { readonly kind: "crash" | "restart"; readonly x: number; readonly y: number }[] = [];
  /** The hidden-labels notes of the last frame, with what each leaves out. */
  private summaryNotes: { readonly box: Box; readonly names: readonly string[] }[] = [];
  /** Notes of the last frame drawn in their short forms, with their whole text, for their tooltips. */
  private noteTitles: { readonly box: Box; readonly text: string }[] = [];
  /** The playhead of the last frame: the x of its line and the time its label reads, or null when it is off the plot. */
  private head: { readonly x: number; readonly ns: number; readonly text: string } | null = null;

  constructor(ctx: CanvasRenderingContext2D, layer: CanvasRenderingContext2D | null = null) {
    this.ctx = ctx;
    this.main = ctx;
    this.layer = layer;
  }

  setModel(model: TimelineModel | null): void {
    this.model = model;
    this.scene.clear();
    this.bandTexts.clear();
  }

  /**
   * Forgets measured text widths and redraws everything on the next frame.
   * Call it once the web fonts have loaded: widths measured in a fallback
   * face would size label boxes for the wrong glyphs.
   */
  clearTextCache(): void {
    this.widths.clear();
    this.widthCount = 0;
    this.scene.clear();
    // The places worked out for labels were sized with the old widths: kept, a label measured in the fallback face
    // would be drawn in the web font on a pill too narrow for it, and the arrows and crosses beside it would cut
    // its first and last letters.
    this.spotMemos = [];
    this.tickCache = null;
  }

  /** Text drawn on the plot in the last frame: state chips, deadline and violation labels, arrow labels. */
  get texts(): readonly { readonly box: Box; readonly text: string; readonly seq: number; readonly flight?: number; readonly leader?: { readonly x: number; readonly y: number }; readonly border: string | null; readonly size: number; readonly edge?: boolean; readonly row?: boolean; readonly timer?: boolean; readonly breakNote?: boolean }[] {
    return this.chips;
  }

  /** Freeze-frame step badges drawn in the last frame, at their centres. */
  get stepBadges(): readonly Badge[] {
    return this.badges;
  }

  /**
   * What the last frame drew where, in CSS pixels of the canvas, for the end-to-end layout checks (LayoutProbe): read
   * on request only, never while drawing.
   */
  layoutProbe(): LayoutProbe {
    const focusRing = FOCUS_RING_R + FOCUS_RING_W / 2;
    return {
      size: { width: this.width, height: this.height, dpr: this.dpr },
      badges: this.badges.map((b) => ({ n: b.n, x: b.x, y: b.y, r: BADGE_R + 1 })),
      heads: this.heads.map((h) => ({ ...h, half: HEAD_HALF_PX })),
      violations: this.diamonds.map((d) => ({ x: d.x, y: d.y, r: VIOLATION_R, ring: this.rings.some((r) => r.x === d.x && r.y === d.y) ? focusRing : 0 })),
      lines: [...(this.headLineX === null ? [] : [{ x: this.headLineX, half: 0.5 }]), ...this.diamonds.map((d) => ({ x: d.x, half: 1 }))],
      clocks: this.clocks.map((c) => ({ x: c.x, y: c.y, r: CLOCK_OUTER_PX })),
      labels: this.chips.map((c) => ({ text: c.text, box: c.box })),
    };
  }

  /** Tick labels on the ruler in the last frame. */
  get ticksDrawn(): readonly string[] {
    return this.tickTexts;
  }

  /** Tick labels on the ruler in the last frame, with their boxes. */
  get tickLabels(): readonly { readonly label: string; readonly box: Box; readonly ns: number; readonly exact: boolean }[] {
    return this.tickPlaces;
  }

  /** Messages in the last frame folded into another of their burst of retries (retryBursts), so not drawn. */
  get foldedRetries(): number {
    return this.folded;
  }

  /** Ticks in the last frame whose labels only the playhead's time kept out. */
  get ticksUnderPlayhead(): number {
    return this.tickUnderHead;
  }

  /** The box of the playhead's time on the ruler in the last frame, or null. */
  get playheadLabelBox(): Box | null {
    return this.headBox;
  }

  /** The cross of each lost message and the clock of each delayed one in the last frame, by the message's send. */
  get faultGlyphs(): readonly { readonly send: number; readonly x: number; readonly y: number }[] {
    return this.faultMarks;
  }

  /** The drawn parts of the arrows in the last frame. */
  get arrowPieces(): readonly Piece[] {
    return this.pieces;
  }

  /** How each of the selected payment's messages was stroked in the last frame, by send seq. */
  get strokes(): ReadonlyMap<number, Stroke> {
    return this.strokeOf;
  }

  /** How the other payments' messages were stroked in the last frame, or null when none were drawn. */
  get backgroundStroke(): Stroke | null {
    return this.bgStroke;
  }

  /** The axis breaks in the last frame, by canvas x. */
  get breaksDrawn(): readonly { readonly x0: number; readonly x1: number }[] {
    return this.breakSpans;
  }

  /** The dots of the messages in flight at the playhead in the last frame. */
  get inFlightDots(): readonly { readonly send: number; readonly x: number; readonly y: number }[] {
    return this.dots.slice(0, this.dotCount);
  }

  /** The playhead of the last frame: the x its line is drawn at and the time its label reads, or null off the plot. */
  get playhead(): { readonly x: number; readonly ns: number; readonly text: string } | null {
    return this.head;
  }

  /** The node-down bands of the last frame, by their boxes. */
  get downBands(): readonly Box[] {
    return this.downBoxes;
  }

  /** The crash and restart marks drawn at the edges of the node-down bands in the last frame. */
  get bandMarks(): readonly { readonly kind: "crash" | "restart"; readonly x: number; readonly y: number }[] {
    return this.bandEdges;
  }

  /** The glyphs of the last frame that labels keep off: events, arrowheads, crosses, clocks. */
  get glyphs(): readonly Box[] {
    return this.glyphBoxes;
  }

  /** The lane a canvas y lies in for the last frame's lanes: -1 for the client lane, null above it or below the lanes. */
  laneAt(y: number, lanes: number): number | null {
    const bottom = this.height - noteHeightFor(this.width);
    if (y < RULER || y > bottom) return null;
    const rows = this.lastRows.length === lanes + 1 ? this.lastRows : evenRows(this.width, bottom, lanes);
    const i = rows.findIndex((row) => y < row.bottom);
    return (i < 0 ? rows.length : i) - 1 >= lanes ? lanes - 1 : (i < 0 ? rows.length : i) - 1;
  }

  /** The lanes' extents in the last frame, the client's first. */
  get laneRows(): readonly { readonly top: number; readonly bottom: number }[] {
    return this.lastRows;
  }

  /** The y of a lane's line in the last frame; -1 is the client lane. */
  laneCentre(lane: number): number {
    const row = this.lastRows[lane + 1];
    return row === undefined ? 0 : (row.top + row.bottom) / 2;
  }

  resize(cssWidth: number, cssHeight: number, dpr: number): void {
    // Resizing a canvas clears it and drops the cached scene: skip it when nothing changed.
    if (cssWidth === this.width && cssHeight === this.height && dpr === this.dpr && cssWidth > 0) return;
    this.width = cssWidth;
    this.height = cssHeight;
    this.dpr = dpr;
    this.scene.clear();
    for (const c of [this.main, this.layer]) {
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
    const bottom = this.height - noteHeightFor(this.width);
    const { top, laneH } = lanesFor(this.width, bottom, v.lanes.length);
    const rows = this.rowsFor(v, bottom);
    this.lastRows = rows;
    const warp = v.warp ?? TimeWarp.IDENTITY;
    const slack = MIN_ARROW_PX * v.nsPerPx;
    const tFrom = warp.t(v.t0 - slack);
    const tTo = warp.t(v.t0 + (right - gutter) * v.nsPerPx + slack);
    const from = m === null ? 1 : Math.max(1, m.firstAtOrAfter(tFrom));
    const to = m === null ? 0 : Math.min(m.length, m.lastAtOrBefore(tTo));
    return { gutter, top: rows[1]?.top ?? top, warp, right, bottom, laneH, rows, t0: v.t0, nsPerPx: v.nsPerPx, from, to, runEnd: m?.endNs ?? 0 };
  }

  /**
   * The lanes' extents (see Geometry.rows): in a freeze-frame, the lanes where no event of the chain happens are thin
   * named rows, so the lanes the story runs on have the height.
   */
  private rowsFor(v: TimelineViewState, bottom: number): Extent[] {
    const even = evenRows(this.width, bottom, v.lanes.length);
    const m = this.model;
    if (m === null || v.chain == null || this.labelMode(v) !== "chain") return even;
    const used = new Set<number>();
    for (const q of v.chain) {
      if (q < 1 || q > m.length) continue;
      const lane = this.laneOrClient(m.decoder.node(q));
      if (lane !== null) used.add(lane);
    }
    const thin = even.length - used.size;
    if (used.size === 0 || thin === 0) return even;
    const share = (bottom - RULER - thin * THIN_ROW_PX) / used.size;
    if (share <= THIN_ROW_PX) return even;
    const out: Extent[] = [];
    let y = RULER;
    for (let i = 0; i < even.length; i++) {
      const h = used.has(i - 1) ? share : THIN_ROW_PX;
      out.push({ top: y, bottom: y + h });
      y += h;
    }
    return out;
  }

  /** Plot x of virtual time t. */
  private x(g: Geometry, t: number): number {
    return g.gutter + (g.warp.u(t) - g.t0) / g.nsPerPx;
  }

  /** Virtual time at canvas x. */
  private timeAtX(g: Geometry, x: number): number {
    return g.warp.t(g.t0 + (x - g.gutter) * g.nsPerPx);
  }

  /** The y of a lane's line; lane -1 is the client lane. */
  private laneY(g: Geometry, lane: number): number {
    const row = this.laneBand(g, lane);
    return (row.top + row.bottom) / 2;
  }

  /** The height of the lane a canvas y lies in. */
  private rowHAt(g: Geometry, y: number): number {
    const row = g.rows.find((r) => y < r.bottom);
    return row === undefined ? g.laneH : row.bottom - row.top;
  }

  /** The height of a lane, or of the client lane for -1. */
  private laneH(g: Geometry, lane: number): number {
    const row = this.laneBand(g, lane);
    return row.bottom - row.top;
  }

  /** The vertical extent of a lane, or of the client lane for -1. */
  private laneBand(g: Geometry, lane: number): Extent {
    return g.rows[Math.max(0, lane + 1)] ?? (lane < 0 ? { top: RULER, bottom: g.top } : { top: g.top + g.laneH * lane, bottom: g.top + g.laneH * (lane + 1) });
  }

  /** The lane of a node, with the client's lane as -1, or null when the node has no lane. */
  private laneOrClient(node: number): number | null {
    if (node === NodeID.NodeClient) return -1;
    const l = this.lane(node);
    return l < 0 ? null : l;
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
    let byText = this.widths.get(font);
    let w = byText?.get(text);
    if (w === undefined) {
      this.ctx.font = font;
      const m = this.ctx.measureText(text) as TextMetrics | undefined;
      w = m?.width ?? text.length * 6.6;
      if (this.widthCount > WIDTH_CACHE) {
        this.widths.clear();
        this.widthCount = 0;
        byText = undefined;
      }
      if (byText === undefined) {
        byText = new Map();
        this.widths.set(font, byText);
      }
      byText.set(text, w);
      this.widthCount++;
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
      this.dotCount = 0;
      this.flyingCount = 0;
      this.scene.clear();
      this.stats = NO_STATS;
      return NO_STATS;
    }
    const layer = this.layer;
    const kept = this.sceneGeometry;
    if (layer !== null && kept !== null && this.scene.matches(v)) {
      this.copyScene(layer);
      this.drawInFlight(kept, v, model);
      return this.stats;
    }
    this.mapLanes(v.lanes);
    const g = this.geometry(v);
    this.ctx = layer ?? main;
    this.clear(v.palette, true);
    this.drawBackdrop(g, v, model);
    this.drawPlayheadLine(g, v);
    const stats = this.drawScene(g, v, model);
    this.drawRuler(g, v, model);
    this.stats = { ...stats, from: g.from, to: g.to };
    if (layer !== null) {
      this.scene.take(v);
      this.sceneGeometry = g;
      this.copyScene(layer);
    }
    this.drawInFlight(g, v, model);
    return this.stats;
  }

  /** Copies the scene's layer onto the canvas. */
  private copyScene(layer: CanvasRenderingContext2D): void {
    const main = this.main;
    this.ctx = main;
    main.setTransform(1, 0, 0, 1, 0, 0);
    main.globalAlpha = 1;
    main.drawImage(layer.canvas, 0, 0);
    main.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  /** Messages in flight at the last frame's playhead: while there are some, a frame between two events moves them. */
  get flying(): number {
    return this.flyingCount;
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
    this.others = null;
    this.strokeOf = new Map();
    this.bgStroke = null;
    if (v.selectedTxn !== null && v.allTraffic) background = this.drawBackground(g, v, model);
    const fg = v.selectedTxn !== null ? this.paymentLayer(g, v, model) : this.trafficLayer(g, v, model);
    ctx.restore();
    this.drawLabels(g, v);
    return { ...fg, events: fg.events + background, from: g.from, to: g.to };
  }

  private drawPlayheadLine(g: Geometry, v: TimelineViewState): void {
    const x = this.x(g, v.playheadNs);
    this.head = null;
    this.headLineX = null;
    if (x < g.gutter || x > g.right) return;
    this.headLineX = Math.round(x) + 0.5;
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
      const row = this.laneBand(g, i);
      ctx.fillRect(g.gutter, row.top, this.width - g.gutter, row.bottom - row.top);
      ctx.strokeStyle = p.track;
      ctx.lineWidth = 1;
      ctx.beginPath();
      const y = Math.round(this.laneY(g, i)) + 0.5;
      ctx.moveTo(g.gutter, y);
      ctx.lineTo(this.width, y);
      ctx.stroke();
    });
    // The client lane: a thin dashed line the client's requests leave from and its replies arrive at.
    ctx.strokeStyle = p.grid;
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    const cy = Math.round(this.laneY(g, -1)) + 0.5;
    ctx.moveTo(g.gutter, cy);
    ctx.lineTo(this.width, cy);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  private drawLabels(g: Geometry, v: TimelineViewState): void {
    const ctx = this.ctx;
    const p = v.palette;
    ctx.globalAlpha = 1;
    ctx.fillStyle = p.bg;
    ctx.fillRect(0, 0, g.gutter, this.height);
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    if (this.width < NARROW) {
      this.drawShortLabels(g, v);
      return;
    }
    const room = g.gutter - 20;
    // The client lane has the lanes' treatment, its accent the dim text colour: it is no node of the simulation.
    const cy = this.laneY(g, -1);
    const thinClient = this.laneH(g, -1) < 30;
    this.nameplate(p, 3, g.gutter - 8, cy, thinClient ? 18 : 26);
    ctx.fillStyle = p.textDim;
    ctx.fillRect(6, cy - (thinClient ? 7 : 9), 4, thinClient ? 14 : 18);
    ctx.fillStyle = p.text;
    const clientFont = `600 11px ${p.font}`;
    ctx.font = clientFont;
    ctx.fillText(this.fit(CLIENT_LANE.label, clientFont, room), 16, thinClient ? cy : cy - 4);
    ctx.fillStyle = p.textDim;
    const roleFont = `${String(SMALL_FONT)}px ${p.font}`;
    ctx.font = roleFont;
    if (!thinClient) ctx.fillText(this.fit("payer app", roleFont, room), 16, cy + 7);
    v.lanes.forEach((lane, i) => {
      const y = this.laneY(g, i);
      // A thin row (a freeze-frame's lane without a chain event) has room for the name alone.
      const thin = this.laneH(g, i) < 30;
      this.nameplate(p, 3, g.gutter - 8, y, thin ? 18 : 30);
      ctx.fillStyle = laneColor(p, lane);
      ctx.fillRect(6, y - (thin ? 7 : 12), 4, thin ? 14 : 24);
      ctx.fillStyle = p.text;
      const nameFont = `600 12px ${p.font}`;
      ctx.font = nameFont;
      ctx.fillText(this.fit(lane.label, nameFont, room), 16, lane.role === "" || thin ? y : y - 6);
      if (thin) return;

      ctx.fillStyle = p.textDim;
      ctx.font = roleFont;
      const role = this.textWidth(lane.role, roleFont) <= room ? lane.role : (SHORT_ROLES[lane.role] ?? lane.role);
      ctx.fillText(this.fit(role, roleFont, room), 16, y + 8);
    });
  }

  /**
   * A narrow canvas's lane names: an accent bar, the node's name, and its role in a short form on a second line, so a
   * phone says which bank pays and which is paid.
   */
  private drawShortLabels(g: Geometry, v: TimelineViewState): void {
    const ctx = this.ctx;
    const p = v.palette;
    const room = g.gutter - 10;
    const font = `600 ${String(SMALL_FONT)}px ${p.font}`;
    const roleFont = `${String(SMALL_FONT)}px ${p.font}`;
    const name = (y: number, accent: string, text: string, role: string, h: number) => {
      const short = PHONE_ROLES[role] ?? role;
      this.nameplate(p, 0, g.gutter - 2, y, h + 4);
      ctx.fillStyle = accent;
      ctx.fillRect(2, y - h / 2, 3, h);
      ctx.fillStyle = p.text;
      ctx.font = font;
      ctx.fillText(this.fit(text, font, room), 8, short === "" ? y : y - 6);
      if (short === "") return;
      ctx.fillStyle = p.textDim;
      ctx.font = roleFont;
      ctx.fillText(this.fit(short, roleFont, room), 8, y + 6);
    };
    // A thin row (a freeze-frame's lane without a chain event) has room for the name alone.
    const thin = (lane: number) => this.laneH(g, lane) < 30;
    // The client's lane is NARROW_CLIENT_H tall, room for its role under its name: "app".
    const thinClient = this.laneH(g, -1) < NARROW_CLIENT_H;
    name(this.laneY(g, -1), p.textDim, CLIENT_LANE.label, thinClient ? "" : CLIENT_LANE.role, thinClient ? 14 : 20);
    v.lanes.forEach((lane, i) => {
      name(this.laneY(g, i), laneColor(p, lane), lane.label, thin(i) ? "" : lane.role, thin(i) ? 14 : 24);
    });
  }

  /** A station's nameplate in the gutter, from x to x + w, centred on its lane's line at y. */
  private nameplate(p: TimelinePalette, x: number, w: number, y: number, h: number): void {
    const ctx = this.ctx;
    ctx.fillStyle = p.plate;
    ctx.strokeStyle = p.grid;
    ctx.lineWidth = 1;
    roundRect(ctx, x + 0.5, Math.round(y - h / 2) + 0.5, w, h, 3);
    ctx.fill();
    ctx.stroke();
  }

  /** The text, cut with an ellipsis if it is wider than `room`, so it never runs into the plot. */
  private fit(text: string, font: string, room: number): string {
    if (this.textWidth(text, font) <= room) return text;
    let n = text.length - 1;
    while (n > 1 && this.textWidth(`${text.slice(0, n)}…`, font) > room) n--;
    return `${text.slice(0, n)}…`;
  }

  /** A band's name, its label, and its tooltip: they depend on the model alone, so each is written once. */
  private bandText(m: TimelineModel, b: Band, crash: boolean): BandText {
    let t = this.bandTexts.get(b);
    if (t === undefined) {
      t = crash ? crashText(m, b) : partitionText(m, b);
      this.bandTexts.set(b, t);
    }
    return t;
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
      const t = this.bandText(m, b, false);
      out.push({ x0: s[0], x1: s[1], top, h, label: t.label, name: t.name, tip: t.tip });
    }
    for (const b of m.crashes) {
      const lane = this.lane(b.node);
      const s = span(b.start, b.end);
      if (lane < 0 || s === null) continue;
      const restart = b.end > m.length ? undefined : this.x(g, m.timeOf(b.end));
      const row = this.laneBand(g, lane);
      const t = this.bandText(m, b, true);
      out.push({ x0: s[0], x1: s[1], top: row.top + 2, h: row.bottom - row.top - 4, label: t.label, name: t.name, tip: t.tip, crash: this.x(g, m.timeOf(b.start)), restart });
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
    const edges: { kind: "crash" | "restart"; x: number; y: number }[] = [];
    for (const b of this.bandsInView(g, m)) {
      this.tintBand(p, b, b.x0, b.x1);
      // The crash itself: a bar across the lane with a cross at its top, where the node went down; the restart: a
      // bar with an upward triangle at its top, where it came back. Both are in the legend.
      if (b.crash !== undefined && b.crash >= g.gutter && b.crash <= g.right) {
        ctx.globalAlpha = 1;
        ctx.fillStyle = p.dropped;
        ctx.fillRect(b.crash - 1, b.top, 2, b.h);
        ctx.strokeStyle = p.dropped;
        cross(ctx, b.crash, b.top + 5, 3.5);
        edges.push({ kind: "crash", x: b.crash, y: b.top });
      }
      if (b.restart !== undefined && b.restart >= g.gutter && b.restart <= g.right) {
        ctx.globalAlpha = 1;
        ctx.fillStyle = p.text;
        ctx.fillRect(b.restart - 1, b.top, 2, b.h);
        ctx.beginPath();
        ctx.moveTo(b.restart, b.top + 1);
        ctx.lineTo(b.restart + 4.5, b.top + 8);
        ctx.lineTo(b.restart - 4.5, b.top + 8);
        ctx.closePath();
        ctx.fill();
        edges.push({ kind: "restart", x: b.restart, y: b.top });
      }
    }
    this.bandEdges = edges;
    ctx.globalAlpha = 1;
  }

  /** A band's tint and its top edge from x0 to x1. */
  private tintBand(p: TimelinePalette, b: BandView, x0: number, x1: number): void {
    if (x1 <= x0) return;
    const ctx = this.ctx;
    // The band's own colour (a node down, a partition), opaque enough to read on either theme: 1.3:1 to the lane.
    ctx.globalAlpha = 1;
    ctx.fillStyle = b.crash === undefined ? p.partition : p.crash;
    ctx.fillRect(x0, b.top, x1 - x0, b.h);
    ctx.globalAlpha = 0.5;
    ctx.strokeStyle = p.textDim;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x0, Math.round(b.top) + 0.5);
    ctx.lineTo(x1, Math.round(b.top) + 0.5);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  /**
   * The names of the bands in view ("switch down, 33 ms"), inside the band
   * where it is wide enough, else beside its start, clear of arrows, drawn
   * on a pill of the background.
   */
  private placeBandLabels(g: Geometry, v: TimelineViewState, m: TimelineModel, placer: LabelPlacer, avoid: Avoid): { texts: PlacedText[]; missed: BandView[] } {
    const out: PlacedText[] = [];
    const missed: BandView[] = [];
    const font = `500 ${CHIP_FONT}px ${v.palette.font}`;
    for (const b of this.bandsInView(g, m)) {
      const before = out.length;
      // The name and how long the outage lasts, else the name alone ("switch down").
      const forms = [...new Set([b.label, b.name])];
      for (const text of forms) {
        const w = this.textWidth(text, font) + 6;
        const x = Math.max(g.gutter + 2, b.x0 + 2);
        const end = Math.min(b.x1, g.right);
        const xs: number[] = [];
        if (x + w <= end) for (let cx = x; cx + w <= end; cx += 4) xs.push(cx);
        xs.push(x, x - w + 4, end - 4);
        const ys = [b.top + 2, b.top + b.h - LABEL_H - 2, b.top + (b.h - LABEL_H) / 2];
        // A break inside the band (a phone's cut of a long outage) is the band's own: its name may sit over it, on its pill.
        const foreignBreak = (c: Box) => this.breakSpans.some((k) => (k.x0 < b.x0 || k.x1 > b.x1) && c.x < k.x1 + ZIGZAG + BREAK_CLEAR_PX && c.x + c.w > k.x0 - ZIGZAG - BREAK_CLEAR_PX);
        const box = placer.placeClear(
          ys.flatMap((cy) => xs.map((cx) => ({ x: clampInto(cx, w, g.gutter + 2, g.right - 2), y: cy, w, h: LABEL_H }))),
          (c) => avoid.crossesArrow(c) || avoid.onViolation(c) || (avoid.onBreak(c) && foreignBreak(c)),
        );
        if (box === null) continue;
        out.push({ box, text, color: v.palette.textDim, dim: false, seq: 0, border: null, bold: false, size: CHIP_FONT, tip: b.tip });
        break;
      }
      if (out.length === before && b.x1 > g.gutter && b.x0 < g.right) missed.push(b);
    }
    return { texts: out, missed };
  }

  /**
   * The names of the bands in view that found no room on the lanes (a sliver at the window's edge, or crowded by
   * arrows), in the row under the lanes near the band: every band in view is named. A band
   * named by the note of a break that cuts it needs no other.
   */
  private placeBandNotes(g: Geometry, v: TimelineViewState, bands: readonly BandView[], named: readonly PlacedText[], placer: LabelPlacer): PlacedText[] {
    const font = `600 ${CHIP_FONT}px ${v.palette.font}`;
    const out: PlacedText[] = [];
    for (const b of bands) {
      if (named.some((t) => t.text.includes(b.name))) continue;
      const mid = (Math.max(b.x0, g.gutter) + Math.min(b.x1, g.right)) / 2;
      for (const text of [...new Set([b.label, b.name])]) {
        const w = this.textWidth(text, font) + 8;
        const candidates = noteRows(g.bottom, this.height).flatMap((y) => {
          const row: Box[] = [];
          for (let x = g.gutter + 2; x + w <= g.right - 2; x += 4) if (Math.abs(x + w / 2 - mid) <= BREAK_NOTE_REACH * w) row.push({ x, y, w, h: LABEL_H });
          return row.sort((a, c) => Math.abs(a.x + w / 2 - mid) - Math.abs(c.x + w / 2 - mid));
        });
        const box = placer.place(candidates);
        if (box === null) continue;
        out.push({ box, text, color: v.palette.textDim, dim: false, seq: 0, border: null, bold: false, size: CHIP_FONT, tip: b.tip });
        break;
      }
    }
    return out;

  }

  private drawGrid(g: Geometry, v: TimelineViewState): void {
    const ctx = this.ctx;
    const ticks = this.ticks(g, v);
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
    const ticks = this.ticks(g, v);
    // Two rows: the playhead's time on top, the tick labels under it, so neither ever hides the other.
    const font = `10px ${p.font}`;
    const row = RULER - TICK_ROW / 2 - 1;
    ctx.font = font;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    const head = this.playheadBox(g, v, m);
    const breaks = this.breaksInView(g);
    ctx.strokeStyle = p.grid;
    ctx.fillStyle = p.textDim;
    ctx.beginPath();
    const drawn: Box[] = [];
    const labels: string[] = [];
    const placed: { label: string; box: Box; ns: number; exact: boolean }[] = [];
    let underHead = 0;
    for (const t of ticks) {
      const x = Math.round(this.x(g, t.ns)) + 0.5;
      ctx.moveTo(x, RULER - 5);
      ctx.lineTo(x, RULER);
      const w = this.textWidth(t.label, font);
      // Centred on its tick, else slid along it as little as it takes, as far as just beside it.
      const lefts = [x - w / 2];
      for (let d = 2; d <= w / 2 + 3; d += 2) lefts.push(x - w / 2 + Math.min(d, w / 2 + 3), x - w / 2 - Math.min(d, w / 2 + 3));
      let done = false;
      for (const bx of lefts) {
        const box = { x: bx, y: RULER - TICK_ROW, w, h: TICK_ROW };
        const clear =
          box.x >= g.gutter &&
          box.x + w <= this.width &&
          // Apart from the last number by a clear gap, so two never read as one.
          !drawn.some((d) => overlaps(box, d, TICK_LABEL_GAP_PX)) &&
          // Clear of the zigzags (which reach ZIGZAG_HALF beyond their lines) by TICK_CLEAR_PX.
          !breaks.some((b) => box.x < b.x1 - 2 + ZIGZAG_HALF + TICK_CLEAR_PX && box.x + w > b.x0 + 2 - ZIGZAG_HALF - TICK_CLEAR_PX);
        // And of the playhead's time, by as much.
        if (clear && !(head !== null && overlaps(box, head.box, HEAD_CLEAR_PX))) {
          ctx.fillText(t.label, bx, row);
          drawn.push(box);
          labels.push(t.label);
          placed.push({ label: t.label, box, ns: t.ns, exact: t.exact });
          done = true;
          break;
        }
      }
      // A tick whose label the playhead's time keeps out keeps its mark; the playhead's label reads that time.
      if (!done && head !== null && x > head.box.x - HEAD_CLEAR_PX - w && x < head.box.x + head.box.w + HEAD_CLEAR_PX + w) underHead++;
    }
    this.tickUnderHead = underHead;
    ctx.stroke();
    this.tickTexts = labels;
    this.tickPlaces = placed;
    this.headBox = head?.box ?? null;
    // The ruler's unit, once, in the corner above the lane names.
    ctx.fillStyle = p.bg;
    ctx.fillRect(0, 0, g.gutter, RULER);
    ctx.fillStyle = p.textDim;
    // On a narrow canvas the corner holds the unit alone; the gutter is wide enough for the title now.
    ctx.font = `${String(SMALL_FONT)}px ${p.font}`;
    ctx.fillText(this.width < NARROW ? `(${this.rulerUnit(g)})` : `time (${this.rulerUnit(g)})`, this.width < NARROW ? 8 : 16, row);
    ctx.font = font;
    ctx.strokeStyle = p.grid;
    ctx.beginPath();
    ctx.moveTo(g.gutter, RULER - 0.5);
    ctx.lineTo(this.width, RULER - 0.5);
    ctx.stroke();
    for (const b of breaks) this.drawBreak(p, b.x0, b.x1, 0, RULER);
    this.drawPlayhead(v, head);
  }

  /** Axis breaks in view, at their canvas x. */
  private breaksInView(g: Geometry): { readonly b: AxisBreak; readonly x0: number; readonly x1: number }[] {
    const out: { b: AxisBreak; x0: number; x1: number }[] = [];
    const w = g.warp.width / g.nsPerPx;
    g.warp.breaks.forEach((b, i) => {
      const x0 = g.gutter + (g.warp.axisFrom(i) - g.t0) / g.nsPerPx;
      if (x0 + w >= g.gutter && x0 <= g.right) out.push({ b, x0, x1: x0 + w });
    });
    return out;
  }

  /**
   * An axis break from x0 to x1 between y0 and y1: the background over
   * whatever lies there, between two zigzag edges, so the reader sees that
   * time is cut there.
   */
  private drawBreak(p: TimelinePalette, x0: number, x1: number, y0: number, y1: number, under?: () => void): void {
    const ctx = this.ctx;
    ctx.globalAlpha = 1;
    ctx.fillStyle = p.bg;
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
    under?.();
    ctx.strokeStyle = p.textDim;
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.7;
    ctx.beginPath();
    for (const x of [x0 + 2, x1 - 2]) {
      ctx.moveTo(x, y0);
      for (let y = y0, i = 0; y < y1; y += ZIGZAG, i++) ctx.lineTo(x + (i % 2 === 0 ? ZIGZAG_HALF : -ZIGZAG_HALF), Math.min(y1, y + ZIGZAG));
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  /**
   * Ticks for the window. Each stretch of linear axis between two breaks
   * gets round ticks at a 1-2-5 step, TICK_GAP_PX apart or closer (down to
   * TICK_SPREAD_PX, TICK_NARROW_PX on a phone) so that every stretch wide
   * enough has one and the ruler has MIN_TICKS. A stretch where no such
   * multiple falls gets one tick as round as it allows (timeTicks); a stretch
   * that still has none, a segment of one instant among them, gets a tick at
   * the time of its first event (`exact`), so every segment reads a time.
   * Every label has the number of decimals the finest
   * step needs, in the run's unit (three with an exact tick), so the ruler
   * reads with one precision. Stretches are disjoint, so no two ticks repeat
   * a value. Before and after the fitted extent the scale is another: those
   * stretches get ticks only when no stretch inside it is in view.
   */
  private ticks(g: Geometry, v: TimelineViewState): readonly RulerTick[] {
    // The ruler is drawn on every frame; its ticks change only with the view.
    const c = this.tickCache;
    const chain = this.labelMode(v) === "chain" ? v.chain : null;
    if (c !== null && c.t0 === g.t0 && c.nsPerPx === g.nsPerPx && c.gutter === g.gutter && c.right === g.right && c.warp === g.warp && c.runEnd === g.runEnd && c.events === v.paymentEvents && c.chain === chain) return c.ticks;
    const plot = g.right - g.gutter;
    const uTo = g.t0 + plot * g.nsPerPx;
    const w = g.warp;
    const e = w.extent;
    const lo = e === null ? -Infinity : w.u(e.from);
    const hi = e === null ? Infinity : w.u(e.to);
    // Whole stretches between the breaks and the extent's ends, in axis positions, each marked inner or outer.
    const cuts = [lo, ...w.breaks.flatMap((_, i) => [w.axisFrom(i), w.axisFrom(i) + w.width]), hi];
    const whole: { a: number; b: number; inner: boolean }[] = [{ a: -Infinity, b: lo, inner: false }];
    for (let i = 0; i + 1 < cuts.length; i += 2) whole.push({ a: cuts[i] ?? 0, b: cuts[i + 1] ?? 0, inner: true });
    whole.push({ a: hi, b: Infinity, inner: false });
    const visible = whole.map((s) => ({ ...s, va: Math.max(s.a, g.t0), vb: Math.min(s.b, uTo) })).filter((s) => s.vb - s.va > 0);
    const unitMax = g.runEnd;
    const out: { ns: number; step: number; exact: boolean }[] = [];
    const spread = this.width < NARROW ? TICK_NARROW_PX : TICK_SPREAD_PX;
    const instant = (s: (typeof visible)[number]) => Number.isFinite(s.a) && Number.isFinite(s.b) && w.t(s.b) - w.t(s.a) < INSTANT_NS;
    // The time of the first event drawn in a stretch: the payment's, or in a freeze-frame its chain's.
    const firstIn = (s: (typeof visible)[number]): number | null => {
      const m = this.model;
      const list = v.paymentEvents;
      if (m === null || list === null) return null;
      const ta = w.t(s.va);
      const tb = w.t(s.vb);
      let a = 0;
      let b = list.length;
      while (a < b) {
        const mid = (a + b) >> 1;
        if (m.timeOf(list[mid] ?? 0) < ta) a = mid + 1;
        else b = mid;
      }
      for (let i = a; i < list.length; i++) {
        const q = list[i] ?? 0;
        const t = m.timeOf(q);
        if (t > tb) return null;
        if (chain === null || chain.has(q)) return t;
      }
      return null;
    };
    const exact = (s: (typeof visible)[number]) => {
      if ((s.vb - s.va) / g.nsPerPx < TICK_LABEL_PX) return;
      const t = firstIn(s);
      if (t !== null) out.push({ ns: t, step: Infinity, exact: true });
    };
    // Each stretch wide enough for a label, narrowed so its ticks' labels keep clear of the breaks at its ends.
    const runs: { from: number; to: number; px: number; local: number }[] = [];
    const stretch = (s: (typeof visible)[number]) => {
      const ta = w.t(s.va);
      const tb = w.t(s.vb);
      // A segment of one instant has no round value of its own to mark: its instant is its time.
      if (instant(s)) return;
      if ((s.vb - s.va) / g.nsPerPx < TICK_LABEL_PX + 2 * BREAK_CLEAR_PX) return;
      const pad = (TICK_LABEL_PX / 3 + BREAK_CLEAR_PX) * g.nsPerPx;
      const va = s.a > -Infinity && s.va === s.a ? s.va + pad : s.va;
      const vb = s.b < Infinity && s.vb === s.b ? s.vb - pad : s.vb;
      if (vb <= va) return;
      // Virtual nanoseconds per pixel in this stretch.
      runs.push({ from: w.t(va), to: w.t(vb), px: (vb - va) / g.nsPerPx, local: g.nsPerPx / (w.gainAt((ta + tb) / 2) || 1) });
    };
    // MIN_TICKS shared by width, one at least per stretch; when that leaves the ruler short, the widest stretches take more.
    const share = (from: number, spread: number) => {
      const part = runs.slice(from);
      const want = part.map((r) => Math.max(1, Math.round((MIN_TICKS * r.px) / plot)));
      const byWidth = part.map((_, i) => i).sort((i, j) => (part[j]?.px ?? 0) - (part[i]?.px ?? 0));
      // (A stretch's exact tick may stand under the playhead's time: only round ticks count.)
      const round = out.filter((t) => !t.exact).length;
      for (let k = 0; round + want.reduce((x, y) => x + y, 0) < RULER_TICKS && k < byWidth.length; k++) {
        const i = byWidth[k] ?? 0;
        want[i] = Math.max(want[i] ?? 1, Math.floor((part[i]?.px ?? 0) / spread) + 1);
      }
      part.forEach((r, i) => {
        const t = timeTicks(r.from, r.to, r.local, TICK_GAP_PX, want[i] ?? 1, spread, unitMax, finestStep(unitMax) / 10 ** (MAX_DECIMALS - 3));
        for (const x of t.ticks) out.push({ ns: x.ns, step: t.step, exact: false });
      });
    };
    const inner = visible.filter((s) => s.inner);
    for (const s of inner) if (instant(s)) exact(s);
    for (const s of inner) stretch(s);
    // Spread out, unless that leaves the ruler short: then as close as TICK_NARROW_PX.
    const before = out.length;
    share(0, spread);
    if (out.filter((t) => !t.exact).length < RULER_TICKS && spread > TICK_NARROW_PX) {
      out.length = before;
      share(0, TICK_NARROW_PX);
    }
    // A stretch with no round tick reads the time of its first event.
    for (const s of inner) {
      if (!instant(s) && !out.some((t) => w.u(t.ns) >= s.va && w.u(t.ns) <= s.vb)) exact(s);
    }
    // Outside the fitted extent, at another scale, only when the stretches inside it leave the ruler short.
    if (out.length < RULER_TICKS) {
      const n = runs.length;
      for (const s of visible) if (!s.inner) stretch(s);
      share(n, TICK_NARROW_PX);
    }
    // An exact tick reads to a thousandth of the unit, as the playhead does.
    const finest = Math.min(out.length === 0 || out.some((t) => t.exact) ? finestStep(unitMax) : Infinity, ...out.map((t) => t.step));
    const label = (ns: number) => {
      const l = formatAxisTime(ns, finest, unitMax);
      return l.slice(0, l.lastIndexOf(" "));
    };
    const ticks = out.map((t) => ({ ns: t.ns, label: label(t.ns), exact: t.exact })).sort((a, b) => a.ns - b.ns);
    const distinct = ticks.filter((t, i) => ticks.findIndex((x) => x.label === t.label) === i);
    // Ticks of two stretches either side of a break may land close together: one of a pair under TICK_APART_PX
    // apart is dropped, so their numbers never read as one.
    const unique: RulerTick[] = [];
    for (const t of distinct) {
      const last = unique[unique.length - 1];
      if (last === undefined || this.x(g, t.ns) - this.x(g, last.ns) >= TICK_APART_PX) unique.push(t);
    }
    this.tickCache = { t0: g.t0, nsPerPx: g.nsPerPx, gutter: g.gutter, right: g.right, warp: g.warp, runEnd: g.runEnd, events: v.paymentEvents, chain, ticks: unique };
    return unique;
  }

  /** The unit of the ruler's numbers, from the latest time in view. */
  private rulerUnit(g: Geometry): string {
    return unitSuffix(g.runEnd);
  }

  /**
   * The playhead's label: the time its line is drawn at (the time of the
   * event it is on), in the ruler's unit, so it reads against the ruler.
   */
  private playheadBox(g: Geometry, v: TimelineViewState, m: TimelineModel): PlayheadLabel | null {
    if (m.length === 0) return null;
    const x = this.x(g, v.playheadNs);
    const font = `600 11px ${v.palette.font}`;
    const side: -1 | 0 | 1 = x < g.gutter ? -1 : x > g.right ? 1 : 0;
    // The time the line is drawn at, so the label never reads another.
    const time = formatAxisPoint(v.playheadNs, g.runEnd);
    const text = side === -1 ? `< playhead ${time}` : side === 1 ? `playhead ${time} >` : time;
    if (side === 0) this.head = { x: Math.round(x) + 0.5, ns: v.playheadNs, text };
    const w = this.textWidth(text, font) + 10;
    const bx = side === -1 ? g.gutter + 2 : side === 1 ? this.width - w - 2 : clampInto(x - w / 2, w, g.gutter, this.width);
    return { box: { x: bx, y: 1, w, h: RULER - TICK_ROW - 2 }, text, x, side };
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
    const mine = v.selectedTxn === null ? -1 : m.paymentNumber(v.selectedTxn);
    if (g.to - g.from > BACKGROUND_BUDGET) return this.drawDensity(g, v, m);
    ctx.globalAlpha = BACKGROUND_ALPHA;
    ctx.strokeStyle = p.textDim;
    ctx.fillStyle = p.textDim;
    ctx.lineWidth = BACKGROUND_WIDTH;
    this.bgStroke = { color: p.textDim, width: BACKGROUND_WIDTH, alpha: BACKGROUND_ALPHA };
    ctx.beginPath();
    // The heads, three numbers each (x, y, angle), and the payments counted, in arrays kept from draw to draw.
    const heads = this.headPool;
    let headCount = 0;
    const ticks = this.width < NARROW;
    if (this.paymentSeen.length < m.paymentCount) this.paymentSeen = new Int32Array(m.paymentCount);
    const seen = this.paymentSeen;
    const stamp = ++this.paymentStamp;
    let payments = 0;
    let messages = 0;
    m.forEachFlight(g.from, g.to, (i) => {
      const t = m.paymentOf(i);
      if (t >= 0 && t === mine) return;
      const geo = this.flightGeometry(g, m, i);
      if (geo === null) return;
      if (ticks) {
        // On a phone, a short tick on each end's lane, leaving the sender and reaching the receiver: whole diagonals
        // tangle through the selected payment's arrows on a 270 px plot.
        const len = Math.hypot(geo.x1 - geo.x0, geo.y1 - geo.y0);
        const k = len === 0 ? 0 : Math.min(1, OTHERS_TICK_PX / len);
        const dx = (geo.x1 - geo.x0) * k;
        const dy = (geo.y1 - geo.y0) * k;
        ctx.moveTo(geo.x0, geo.y0);
        ctx.lineTo(geo.x0 + dx, geo.y0 + dy);
        ctx.moveTo(geo.x1 - dx, geo.y1 - dy);
        ctx.lineTo(geo.x1, geo.y1);
      } else {
        ctx.moveTo(geo.x0, geo.y0);
        ctx.lineTo(geo.x1, geo.y1);
      }
      // Each with a small head, so the other payments' traffic reads as messages, with a direction.
      if (!ticks && headCount < BACKGROUND_HEADS && geo.x1 >= g.gutter && geo.x1 <= g.right) {
        heads[3 * headCount] = geo.x1;
        heads[3 * headCount + 1] = geo.y1;
        heads[3 * headCount + 2] = Math.atan2(geo.y1 - geo.y0, geo.x1 - geo.x0);
        headCount++;
      }
      messages++;
      if (t >= 0 && seen[t] !== stamp) {
        seen[t] = stamp;
        payments++;
      }
    });
    ctx.stroke();
    ctx.beginPath();
    for (let k = 0; k < headCount; k++) {
      const x = heads[3 * k] ?? 0;
      const y = heads[3 * k + 1] ?? 0;
      const angle = heads[3 * k + 2] ?? 0;
      ctx.moveTo(x - 5 * Math.cos(angle - 0.45), y - 5 * Math.sin(angle - 0.45));
      ctx.lineTo(x, y);
      ctx.lineTo(x - 5 * Math.cos(angle + 0.45), y - 5 * Math.sin(angle + 0.45));
    }
    ctx.stroke();
    this.others = messages > 0 ? { messages, payments } : null;
    if (messages === 0) this.bgStroke = null;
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

  /**
   * The line a message is drawn on, from its sender's lane at its send to
   * its receiver's lane at its delivery or drop. A message that leaves the
   * window ends at the window's edge on its receiver's lane (`leaves`), and
   * one that entered it before the window starts at the edge on its
   * sender's lane (`arrives`), so the visible end of an arrow is always on
   * one of its own lanes, never on a lane it passes.
   */
  private flightGeometry(g: Geometry, m: TimelineModel, i: number): Omit<FlightGeo, "i"> | null {
    const out: MutableFlightGeo = { x0: 0, y0: 0, x1: 0, y1: 0, a: 0, b: 0, leaves: false, arrives: false };
    return this.flightGeometryInto(g, m, i, out) ? out : null;
  }

  /** flightGeometry into `out`, for the frame loop, which allocates nothing: whether the message has a line in view. */
  private flightGeometryInto(g: Geometry, m: TimelineModel, i: number, out: MutableFlightGeo): boolean {
    const d = m.decoder;
    const send = m.flightSend[i] ?? 0;
    const end = m.flightEnd[i] ?? 0;
    // The client's messages start or end on the client lane.
    const a = this.laneOrClient(d.node(send));
    const b = this.laneOrClient(d.peer(send));
    if (a === null || b === null || (a < 0 && b < 0)) return false;
    let x0 = this.x(g, m.timeOf(send));
    let x1 = this.x(g, end > m.length ? m.endNs : m.timeOf(end));
    if (x1 - x0 < MIN_ARROW_PX) x1 = x0 + MIN_ARROW_PX;
    if (x1 < g.gutter - MIN_ARROW_PX || x0 > this.width + MIN_ARROW_PX) return false;
    // Sent inside the plot and delivered past its edge, however near the edge: cut there, with a note. One
    // sent within a few pixels of the edge keeps a stub of MIN_STUB_PX, into the plot's margin.
    const leaves = x1 > g.right && x0 < g.right;
    const arrives = x0 < g.gutter && x1 > g.gutter;
    if (leaves) x1 = Math.max(g.right - EDGE_INSET_PX, x0 + MIN_STUB_PX);
    if (arrives) x0 = Math.min(g.gutter + EDGE_INSET_PX, x1 - MIN_STUB_PX);
    out.x0 = x0;
    out.y0 = this.laneY(g, a);
    out.x1 = x1;
    out.y1 = this.laneY(g, b);
    out.a = a;
    out.b = b;
    out.leaves = leaves;
    out.arrives = arrives;
    return true;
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
    // A window of a busy payment draws its own events only: the next burst, which the view's margin may reach,
    // is counted in the edge note instead of crowding the edge.
    const lo = Math.max(g.from, v.window?.first ?? g.from);
    const hi = Math.min(g.to, v.window?.last ?? g.to);
    for (const i of m.flightsOf(txn)) {
      const send = m.flightSend[i] ?? 0;
      const end = m.flightEnd[i] ?? 0;
      if (end >= lo && send <= hi) flights.push(i);
    }
    const all = v.paymentEvents ?? [];
    let inWindow = all.filter((s) => s >= lo && s <= hi);
    // A freeze-frame draws its chain alone: the payment's other events and messages would be unexplained fragments
    // beside it, and those in its breaks are counted in the breaks' notes.
    const chain = this.labelMode(v) === "chain" ? v.chain : null;
    if (chain !== null) {
      inWindow = inWindow.filter((q) => chain.has(q));
      const on = flights.filter((i) => chain.has(m.flightSend[i] ?? 0) && (chain.has(m.flightEnd[i] ?? 0) || (m.flightEnd[i] ?? 0) > m.length));
      flights.splice(0, flights.length, ...on);
    }
    // Retries are one arrow, and one timer marker, per burst; a freeze-frame or a causal chain shows every member.
    const bursts = v.chain === null && v.steps === null ? this.retryBursts(g, v, m, flights, inWindow) : null;
    this.repeats = bursts?.counts ?? new Map();
    this.folded = bursts?.flights.size ?? 0;
    const shown = bursts === null ? flights : flights.filter((i) => !bursts.flights.has(i));
    const events = bursts === null ? inWindow : inWindow.filter((q) => !bursts.events.has(q));
    // The payment's events outside the window, by time, for the edge notes.
    const tLeft = this.timeAtX(g, g.gutter);
    const tRight = this.timeAtX(g, g.right);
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
    const before = all.slice(0, countBefore(tLeft, false)).concat(all.filter((s) => s < lo && m.timeOf(s) >= tLeft));
    const after = all.filter((s) => s > hi && m.timeOf(s) <= tRight).concat(all.slice(countBefore(tRight, true)));
    return this.drawLayer(g, v, m, shown, events, { before, after });
  }

  /**
   * Bursts of identical retries in the window: runs of the payment's
   * messages with the same sender, receiver, kind, outcome, and fate, and
   * runs of the same timer on one node, each next one within RETRY_BURST_PX
   * of the last. Each run of two or more is drawn as one member, the last
   * one at or before the playhead (else the first), counted "×N" in its
   * label; the others (`flights`, `events`) are not drawn. Messages cut by
   * the window's edges are never folded.
   */
  private retryBursts(g: Geometry, v: TimelineViewState, m: TimelineModel, flights: readonly number[], events: readonly number[]): { flights: Set<number>; events: Set<number>; counts: Map<number, number> } {
    const d = m.decoder;
    const out = { flights: new Set<number>(), events: new Set<number>(), counts: new Map<number, number>() };
    const fold = (items: readonly { id: number; seq: number; key: string | number; x: number }[], hide: Set<number>) => {
      const runs = new Map<string | number, { id: number; seq: number; x: number }[][]>();
      for (const it of [...items].sort((a, b) => a.seq - b.seq)) {
        const list = runs.get(it.key) ?? [];
        const run = list.at(-1);
        const last = run?.at(-1);
        if (run !== undefined && last !== undefined && it.x - last.x <= RETRY_BURST_PX) run.push(it);
        else list.push([it]);
        runs.set(it.key, list);
      }
      for (const list of runs.values()) {
        for (const run of list) {
          if (run.length < 2) continue;
          const keep = [...run].reverse().find((it) => it.seq <= v.position) ?? run[0];
          if (keep === undefined) continue;
          for (const it of run) if (it !== keep) hide.add(it.id);
          out.counts.set(keep.seq, run.length);
        }
      }
    };
    const messages: { id: number; seq: number; key: string; x: number }[] = [];
    for (const i of flights) {
      const send = m.flightSend[i] ?? 0;
      const end = m.flightEnd[i] ?? 0;
      const x0 = this.x(g, m.timeOf(send));
      const x1 = this.x(g, end > m.length ? m.endNs : m.timeOf(end));
      if (x0 < g.gutter || x1 > g.right) continue;
      const outcome = v.traffic.message(i).outcome ?? "";
      messages.push({ id: i, seq: send, key: `${String(d.node(send))}>${String(d.peer(send))}:${String(d.msg(send))}:${outcome}:${String(m.flightStatus[i] ?? 0)}`, x: x0 });
    }
    fold(messages, out.flights);
    // A timer's key is its node and its kind, as one number.
    const timers = events.filter((q) => d.kind(q) === EventKind.EvTimer).map((q) => ({ id: q, seq: q, key: d.node(q) * TIMER_KINDS + d.result(q), x: this.x(g, m.timeOf(q)) }));
    fold(timers, out.events);
    return out;
  }

  private alpha(v: TimelineViewState, seq: number): number {
    if (v.chain !== null) return v.chain.has(seq) ? 1 : 0.45;
    return seq > v.position ? FUTURE_ALPHA : 1;
  }

  /**
   * Which labels a frame asks for. On a freeze-frame only its chain is
   * labelled and the rest of the payment is drawn quietly; otherwise every
   * arrow, nearest the playhead first. A phone's canvas labels the narrated
   * step alone (compactLabels).
   */
  private labelMode(v: TimelineViewState): LabelMode {
    return v.steps !== null && v.chain !== null ? "chain" : "all";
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
    // Arrows and glyphs are drawn first and their markers recorded: no label may cover a cross, a clock, an
    // arrowhead, or an event's glyph. Above the budgets labels are not attempted, so markers are not needed.
    const marks: Box[] | null = labelled && geos.length <= SEGMENT_BUDGET ? [] : null;
    this.faultMarks = [];
    this.clocks = [];
    // Axis breaks cover what lies behind them (other payments' traffic); the selected payment has nothing in
    // them but the arrows that cross them, drawn over them, dashed. Labels keep off them.
    const breaks = this.breaksInView(g);
    // A node that stays down across a break keeps its band through it, so the outage reads as one.
    const downs = this.bandsInView(g, m);
    for (const b of breaks) this.drawBreak(v.palette, b.x0, b.x1, RULER, g.bottom, () => {
      for (const band of downs) this.tintBand(v.palette, band, Math.max(b.x0, band.x0), Math.min(b.x1, band.x1));
    });
    this.breakSpans = breaks.map((b) => ({ x0: b.x0, x1: b.x1 }));
    this.heads = [];
    const arrows = geos.map((geo) => this.drawFlight(v, m, geo, g, marks));
    this.pieces = arrows.flatMap((a) => a.pieces);
    // A label keeps out of a node-down band its arrow does not enter, where it would read as the outage's.
    this.downBoxes = downs.filter((b) => b.crash !== undefined).map((b) => ({ x: b.x0, y: b.top, w: b.x1 - b.x0, h: b.h }));
    const avoid = this.obstacles(g, m, events, this.pieces, breaks, this.downBoxes);
    const drawn = this.drawEventGlyphs(g, v, m, events, marks);
    // Then hard obstacles: step badges, markers, and the playhead line.
    const badges = this.layoutSteps(g, v, m, arrows);
    for (const b of badges) placer.block(badgeBox(b));
    // The crash's cross and the restart's triangle at the top of a node-down band.
    if (marks !== null) for (const e of this.bandEdges) marks.push({ x: e.x - 5, y: e.y, w: 10, h: 10 });
    for (const b of marks ?? []) placer.block(b);
    this.glyphBoxes = marks ?? [];
    const head = this.x(g, v.playheadNs);
    const headBox = head >= g.gutter && head <= g.right ? { x: head - 1, y: RULER, w: 2, h: g.bottom - RULER } : null;
    if (this.width < NARROW) {
      const o: Placing = { placer, avoid, missed: [], mode: "all", which: "states", memo: new Map(), later: [], rowNotes: [], noted: new Set(), head: headBox };
      const texts = labelled ? this.compactLabels(g, v, m, arrows, events, o) : { texts: [], labels: 0, unlabelled: 0 };
      this.summaryNotes = [];
      this.noteTitles = [];
      // The narrated step's label before its chip: no two texts overlap.
      const kept = withoutOverlaps(texts.texts).kept;
      for (const t of kept) this.drawText(v.palette, t);
      this.chips = kept;
      this.drawBadges(v.palette, badges);
      return { events: drawn, flights: flights.length, labels: texts.labels, unlabelled: texts.unlabelled, before: outside?.before.length ?? 0, after: outside?.after.length ?? 0 };
    }
    // Labels claim space in order of importance: the notes at the broken ends of arrows that
    // leave or enter the window, the narrated step's arrow and the payment's messages in flight, the bands, the
    // violation, state chips and deadlines, then the other arrows.
    const priority = this.priorityArrows(v, arrows);
    // What the places depend on, to a tenth of a pixel, hashed twice rather than written out as a string.
    const h = this.spotHash;
    h.reset();
    h.add(this.width).add(this.height).add(mode === "chain" ? 1 : 0).text(v.palette.font).add(events.length).add(events[0] ?? 0).add(events.at(-1) ?? 0);
    for (const q of this.pieces) h.add(q.send).tenth(q.x0).tenth(q.y0).tenth(q.x1).tenth(q.y1);
    h.add(-1);
    for (const b of breaks) h.tenth(b.x0).tenth(b.x1);
    h.add(-2);
    for (const b of marks ?? []) h.tenth(b.x).tenth(b.y);
    const kept = this.spotMemos.find((e) => e.key === h.a && e.key2 === h.b) ?? { key: h.a, key2: h.b, memo: new Map<string, Iterable<Spot>>(), chips: new Map<string, ChipPlaces>() };
    this.spotMemos = [kept, ...this.spotMemos.filter((e) => e !== kept)].slice(0, SPOT_MEMOS);
    const memo = kept.memo;
    this.chipSpots = kept.chips;
    // The payment's state changes at the playhead's instant, which the reader sees happen there: their chips go with
    // the narrated step's arrow, before the other arrows' labels take the room beside their dots.
    const now = labelled && mode !== "chain" ? events.filter((q) => m.decoder.kind(q) === EventKind.EvTransition && m.timeOf(q) === v.playheadNs) : [];
    const later = now.length === 0 ? events : events.filter((q) => !now.includes(q));
    // One layout of the labels; `first` are arrows whose labels go before the state chips.
    const layout = (first: ReadonlySet<number>) => {
      const o: Placing = { placer: placer.clone(), avoid, missed: [], mode, which: "states", memo, later: [], rowNotes: [], noted: new Set(), head: headBox };
      if (headBox !== null) o.placer.block(headBox);
      const pass = (which: Placing["which"], list: readonly number[] = events) => (labelled ? this.placeEventTexts(g, v, m, list, { ...o, which }) : []);
      // The narrated step's arrow and the payment's messages in flight first, then a note for
      // every arrow cut by the window's edge: beside its broken end, else in the row under the lanes.
      const top = this.placeArrowLabels(g, v, arrows, o, (a) => priority.has(a.send), []);
      const notes = labelled ? arrows.filter((a) => a.pieces.length > 0).flatMap((a) => this.placeEndNotes(v, a, o)) : [];
      const bandTexts = labelled ? this.placeBandLabels(g, v, m, o.placer, avoid) : { texts: [], missed: [] };
      const violation = pass("violation");
      const current = pass("states", now);
      const pre = this.placeArrowLabels(g, v, arrows, o, (a) => !priority.has(a.send) && first.has(a.send), top.texts);
      const states = [...violation, ...current, ...pass("states", later)];
      // Deadline labels sit on their timer's dot with few places to go, so they go before the other arrows.
      const deadlines = pass("timers");
      const rest = this.placeArrowLabels(g, v, arrows, o, (a) => !priority.has(a.send) && !first.has(a.send), [...top.texts, ...pre.texts]);
      for (const f of o.later) {
        const t = f();
        if (t !== null) states.push(t);
      }
      const arrowTexts = {
        texts: [...top.texts, ...pre.texts, ...rest.texts, ...notes],
        labels: top.labels + pre.labels + rest.labels,
        unlabelled: top.unlabelled + pre.unlabelled + rest.unlabelled,
        crowded: [...top.crowded, ...pre.crowded, ...rest.crowded],
      };
      return { states, deadlines, arrowTexts, missed: o.missed, bands: bandTexts.texts, unnamed: bandTexts.missed, rowNotes: o.rowNotes };
    };
    let laid = layout(new Set());
    // With few arrows, those whose labels found no room clear of the others get their places before the chips,
    // a few times over, and the layout that leaves the fewest labels crowded or out wins.
    if (arrows.length <= FEW_ARROWS) {
      // A label on another arrow misleads more than a chip left to the hidden-labels note.
      const cost = (l: typeof laid) => ARROW_COST * l.arrowTexts.crowded.length + l.missed.length;
      const first = new Set<number>();
      let last = laid;
      for (let i = 0; i < RELAYOUTS && last.arrowTexts.crowded.length > 0; i++) {
        for (const send of last.arrowTexts.crowded) first.add(send);
        last = layout(first);
        if (cost(last) < cost(laid)) laid = last;
      }
      // Last, every arrow before the chips: a chip left out is still on its lane's dot, an arrow left out is a line.
      if (laid.arrowTexts.crowded.length > 0) {
        last = layout(new Set(arrows.map((a) => a.send)));
        if (cost(last) < cost(laid)) laid = last;
      }
    }
    const { arrowTexts, missed } = laid;
    // No text may overlap another, whatever the passes above placed: the last pass keeps the texts in the lanes in
    // order of priority and leaves out each that overlaps one kept, counting it in the hidden-labels notes.
    const { states, deadlines, bands } = this.clearOfEachOther(laid, priority, missed);
    // Notes about the window share the row under the lanes, so they never cover a lane: the edge notes and
    // the break notes, and the hidden-labels ones. When one finds no room, the notes take their short forms.
    let notes: PlacedText[] = [];
    // The break, edge and others' notes of the pass kept: they come before the notes of cut arrows.
    let core = -1;
    let summaries: PlacedText[] = [];
    let named: typeof this.summaryNotes = [];
    let keptTitles: typeof this.noteTitles = [];
    const wanted = summaryClusters(missed).length;
    // Three passes: the notes whole; the edge notes in their short forms; and the earlier events' as "← 8", so the
    // row keeps room for the notes of cut arrows. A fourth places the break notes before the
    // notes of cut arrows.
    for (const level of [0, 1, 2, 3]) {
      const compact = level > 0;
      const tiny = level > 1;
      const breaksFirst = level > 2;
      const noteH = this.height - g.bottom;
      // Notes keep NOTE_GAP_PX apart, so the row reads as separate notes.
      const notePlacer = new LabelPlacer({ x: g.gutter + 2, y: g.bottom + 1, w: g.right - g.gutter - 4, h: noteH - 1 }, 2, NOTE_GAP_PX - 2);
      if (head >= g.gutter && head <= g.right) notePlacer.block({ x: head - 1, y: g.bottom, w: 2, h: noteH });
      for (const b of badges) notePlacer.block(badgeBox(b));
      // The edge notes take the ends of the row; a break's note may move along to clear them.
      const ends = outside === null ? [] : this.placeEdgeNotes(g, v, m, outside, notePlacer, compact, null, tiny);
      const left = { after: outside !== null && outside.after.length > 0, before: outside !== null && outside.before.length > 0 };
      for (const e of ends) {
        if (outside?.after.includes(e.seq) === true) left.after = false;
        else left.before = false;
      }
      // An edge note the playhead's line keeps from its end moves past the line: in its full form after the break
      // notes, in its short form before them (it is short, and they may move along).
      const past = (): PlacedText[] => (outside === null ? [] : this.placeEdgeNotes(g, v, m, outside, notePlacer, compact, left, tiny));
      // Then the notes of arrows cut by the window's edge with no room in their lanes, at the edge they cross: every
      // such arrow says what it is, where it goes and when.
      const early = compact ? past() : [];
      // In the last pass the break notes go first, so every break says what it cuts where the row is short of room.
      const first = breaksFirst ? this.placeBreakNotes(g, v, breaks, notePlacer) : [];
      this.noteTitles = [];
      const cutEnds = this.placeRowNotes(g, v, laid.rowNotes, notePlacer);
      const titles = this.noteTitles;
      const cut = breaksFirst ? first : this.placeBreakNotes(g, v, breaks, notePlacer);
      const edges = [...ends, ...early, ...(compact ? [] : past())];
      // The bands with no name on the lanes, named under them.
      const bandNotes = this.placeBandNotes(g, v, laid.unnamed, cut, notePlacer);
      // With all traffic, the note that counts the other payments' messages.
      const others = this.placeOthersNote(g, v.palette, notePlacer);
      const n = [...cutEnds, ...cut, ...edges, ...others, ...bandNotes];
      const s = this.placeSummaries(g, v.palette, missed, notePlacer, tiny);
      const names = this.summaryNotes;
      const noted = (outside === null ? 0 : Number(outside.before.length > 0) + Number(outside.after.length > 0)) + breaks.length + Number(this.others !== null) + laid.rowNotes.length;
      // The short forms only when they make room for an edge or break note, else for a cut arrow's, else for a summary.
      const c = n.length - cutEnds.length;
      if (!compact || c > core || (c === core && (n.length > notes.length || (n.length === notes.length && s.length > summaries.length)))) {
        notes = n;
        core = c;
        summaries = s;
        named = names;
        keptTitles = titles;
      }
      if (notes.length === noted && summaries.length === wanted) break;
    }
    // What the notes drawn leave out, for their tooltips: those of the pass kept.
    this.summaryNotes = named;
    this.noteTitles = keptTitles;
    // One name per arrow: an arrow with an end note in its lanes, or with both its end
    // notes placed, takes no label between them. The narrated step's arrow and those in flight keep theirs while their
    // notes are in the row under the lanes, away from them.
    const inLane = new Set<number>();
    const ended = new Map<number, number>();
    for (const t of [...arrowTexts.texts, ...notes]) {
      if (t.edge !== true || t.flight === undefined) continue;
      if (t.row !== true) inLane.add(t.flight);
      ended.set(t.flight, (ended.get(t.flight) ?? 0) + 1);
    }
    const both = new Set(arrows.filter((a) => a.dest !== null && a.origin !== null && (ended.get(a.send) ?? 0) >= 2 && !priority.has(a.send)).map((a) => a.send));
    // A label that counts a burst of retries ("Credit ×2") names the others of the burst too: it stays.
    const drop = (t: PlacedText) => t.flight !== undefined && t.edge !== true && (inLane.has(t.flight) || both.has(t.flight)) && !BURST_COUNT.test(t.text);
    arrowTexts.texts = arrowTexts.texts.filter((t) => !drop(t));
    // The notes under the lanes have a row of their own; this keeps any that would overlap a text kept above out too.
    const shown = new Set(withoutOverlaps([...bands, ...arrowTexts.texts, ...states, ...deadlines, ...notes, ...summaries]).kept);
    const keep = (list: readonly PlacedText[]) => list.filter((t) => shown.has(t));
    for (const t of keep([...bands, ...arrowTexts.texts, ...states, ...deadlines, ...summaries, ...notes])) this.drawText(v.palette, t);
    this.chips = keep([...states, ...deadlines, ...arrowTexts.texts, ...summaries, ...notes, ...bands]);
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
   * The texts in the lanes of the layout kept, with each that overlaps one before it left out, in this order of
   * priority: the labels of the narrated step's arrow and of the payment's messages in flight, the notes at arrows'
   * ends cut by the window's edge, the names of node-down and partition bands, the violation's and the state chips,
   * the timers' labels, and last the other arrows' labels. What is left out is added to `missed`, so the hidden-labels
   * notes count it, and an arrow's label left out counts as an arrow unlabelled.
   */
  private clearOfEachOther(
    laid: { states: PlacedText[]; deadlines: PlacedText[]; bands: PlacedText[]; arrowTexts: { texts: PlacedText[]; labels: number; unlabelled: number } },
    priority: ReadonlySet<number>,
    missed: Missed[],
  ): { states: PlacedText[]; deadlines: PlacedText[]; bands: PlacedText[] } {
    const a = laid.arrowTexts;
    const label = (t: PlacedText) => t.flight !== undefined && t.edge !== true;
    const first = a.texts.filter((t) => label(t) && priority.has(t.flight ?? -1));
    const ends = a.texts.filter((t) => !label(t));
    const others = a.texts.filter((t) => label(t) && !priority.has(t.flight ?? -1));
    const { dropped } = withoutOverlaps([...first, ...ends, ...laid.bands, ...laid.states, ...laid.deadlines, ...others]);
    if (dropped.length === 0) return laid;
    const out = new Set(dropped);
    for (const t of dropped) {
      missed.push({ x: t.leader?.x ?? t.box.x + t.box.w / 2, name: t.tip ?? t.text });
      if (label(t)) {
        a.labels--;
        a.unlabelled++;
      }
    }
    a.texts = a.texts.filter((t) => !out.has(t));
    const keep = (list: readonly PlacedText[]) => list.filter((t) => !out.has(t));
    return { states: keep(laid.states), deadlines: keep(laid.deadlines), bands: keep(laid.bands) };
  }

  /**
   * A phone's labels: the canvas is a compact overview beside the ordered step list, so it names the narrated story
   * step alone, its arrow and the state chip of its state change, and draws the rest as shapes. No notes.
   */
  private compactLabels(g: Geometry, v: TimelineViewState, m: TimelineModel, arrows: readonly ArrowLabel[], events: readonly number[], o: Placing): { texts: PlacedText[]; labels: number; unlabelled: number } {
    const step = v.selectedTxn === null ? null : (v.narrated ?? null);
    if (step === null) return { texts: [], labels: 0, unlabelled: 0 };
    if (o.head !== null) o.placer.block(o.head);
    // Where no place clear of the other arrows and the axis breaks is left, the label goes over them on its pill: it
    // is the one label.
    const over: Placing = { ...o, avoid: { ...o.avoid, crossesArrow: () => false, lineCrosses: () => false, onLine: o.avoid.onViolation, onBreak: () => false }, memo: new Map(), later: [] };
    const own = arrows.filter((a) => a.send === step || a.end === step);
    let named = this.placeArrowLabels(g, v, own, o, () => true, []);
    if (named.unlabelled > 0) named = this.placeArrowLabels(g, v, own, over, () => true, []);
    const chip = narratedChip(m.decoder, v.paymentEvents ?? events, step);
    const placeChip = (p: Placing): PlacedText[] => {
      // The places off its dot are tested against this pass's obstacles, not kept from another scene or pass.
      this.chipSpots = new Map();
      const out = chip === null ? [] : this.placeEventTexts(g, v, m, [chip], { ...p, which: "states" });
      for (const f of p.later) {
        const t = f();
        if (t !== null) out.push(t);
      }
      return out;
    };
    let chips = placeChip(o);
    if (chip !== null && chips.length === 0) chips = placeChip(over);
    return { texts: [...named.texts, ...chips], labels: named.labels, unlabelled: named.unlabelled };
  }

  /**
   * Labels the arrows that ask for one (see labelMode), nearest the playhead
   * first. Arrows with the same label close together share one label with a
   * count ("×3"), placed on the one nearest the playhead. Only the arrows
   * `only` picks are labelled; `prior` are labels already placed. A label
   * that finds no room beside its own arrow, clear of every other, is left
   * out and counted; `crowded` lists those arrows.
   */
  private placeArrowLabels(
    g: Geometry,
    v: TimelineViewState,
    arrows: readonly ArrowLabel[],
    o: Placing,
    only: (a: ArrowLabel) => boolean,
    prior: readonly PlacedText[],
  ): { texts: PlacedText[]; labels: number; unlabelled: number; crowded: number[] } {
    const pos = Math.floor(v.position);
    const dist = (a: ArrowLabel) => Math.min(Math.abs(a.send - pos), Math.abs(a.end - pos));
    // Only arrows with a part in view: a label beside nothing names nothing.
    const shown = arrows.filter((a) => a.pieces.length > 0);
    let wanted = o.mode === "chain" ? shown.filter((a) => a.onChain) : shown;
    wanted = collapseRepeats(wanted, (a) => this.visibleMid(a, g), dist).filter(only);
    // In a freeze-frame, the chain's arrows in causal order, not by distance from the violation: the bug's own message
    // before the later replies.
    const order = (a: ArrowLabel) => (v.steps === null ? dist(a) : a.send);
    wanted.sort((a, b) => Number(b.onChain) - Number(a.onChain) || order(a) - order(b) || a.send - b.send);
    const texts: PlacedText[] = [];
    let labels = 0;
    let unlabelled = 0;
    // A label never sits near another that reads the same, so a repeat is never read as one message.
    const near = (t: PlacedText, b: Box, text: string) => t.text === text && Math.abs(t.box.x - b.x) <= REPEAT_GAP_PX;
    const twin = (b: Box, text: string) => prior.some((t) => near(t, b, text)) || texts.some((t) => near(t, b, text));
    const crowded: number[] = [];
    for (const a of wanted.slice(0, LABEL_BUDGET)) {
      // An arrow cut by the window's edge with no room for its label beside it is named by its end note, which
      // says what it is, where it goes and when: a stub at the edge has little room for both.
      const label = this.placeArrowLabel(v, a, o.placer, o.avoid, twin, o.memo, o.head);
      const named = label === null ? this.placeEndNotes(v, a, o, true) : [];
      texts.push(...named.slice(1));
      const placed = label ?? named[0] ?? null;
      if (placed === null) {
        crowded.push(a.send);
        unlabelled++;
        const mid = this.visibleMid(a, g);
        if (mid !== null) o.missed.push({ x: mid, name: a.full });
      } else {
        texts.push(placed);
        labels++;
      }
    }
    unlabelled += Math.max(0, wanted.length - LABEL_BUDGET);
    return { texts, labels, unlabelled, crowded };
  }

  /**
   * The selected payment's arrows whose labels are placed before every other
   * label: the arrow of the narrated story step (the
   * caption's event, its send or its delivery) and every message of the
   * payment in flight at the playhead.
   */
  private priorityArrows(v: TimelineViewState, arrows: readonly ArrowLabel[]): Set<number> {
    const out = new Set<number>();
    // In a freeze-frame, the causal chain's arrows win the label budget, before every chip and timer: the message
    // the bug turns on (the M05 story's CreditCancel) is always named.
    if (v.steps !== null) return new Set(arrows.filter((a) => a.onChain).map((a) => a.send));
    if (v.selectedTxn === null) return out;
    const step = v.narrated ?? null;
    for (const a of arrows) {
      const flying = a.send <= v.position && v.position < a.end;
      if (flying || (step !== null && (step === a.send || step === a.end))) out.add(a.send);
    }
    return out;
  }

  /** The notes at the broken ends of arrow `a`: where its other end is, and when. */
  private placeEndNotes(v: TimelineViewState, a: ArrowLabel, o: Placing, inLanes = false): PlacedText[] {
    if (o.noted.has(a.send)) return [];
    const out: PlacedText[] = [];
    const rows: RowNote[] = [];
    for (const [text, at, leaving] of [[a.dest, a.destAt, true], [a.origin, a.originAt, false]] as const) {
      if (text === null || at === null) continue;
      const edge = this.placeEndNote(v, a, text, at, leaving, o.placer, o.avoid);
      if (edge !== null) out.push(edge);
      else rows.push({ a, text, x: at.x, leaving });
    }
    // As the arrow's label, only a note in its lanes; the rest wait for the row under the lanes.
    if (inLanes && out.length === 0) {
      return [];
    }
    o.noted.add(a.send);
    o.rowNotes.push(...rows);
    return out;
  }

  /**
   * Notes of arrows cut by the window's edge that found no room in their lanes, in the row under the lanes: as near
   * the cut end as the row allows, in the arrow's colour, whole ("Pay to switch, 0.077 s").
   */
  private placeRowNotes(g: Geometry, v: TimelineViewState, notes: readonly RowNote[], placer: LabelPlacer): PlacedText[] {
    const out: PlacedText[] = [];
    const font = `${CHIP_FONT}px ${v.palette.font}`;
    const lo = g.gutter + 2;
    const hi = g.right - 2;
    const mid = (lo + hi) / 2;
    for (const n of notes) {
      // At the edge its arrow crosses, in the half of the row at that edge, never mid-row or at the far edge; with no
      // room there whole, its short form ("Credit →"), whose tooltip reads it whole.
      const short = n.leaving ? `${n.a.bare} →` : `← ${n.a.bare}`;
      for (const text of [n.text, short]) {
        const w = this.textWidth(text, font) + ARROW_PILL_PAD;
        const xs: number[] = [];
        for (let k = 0; k <= hi - lo; k += 4) {
          const x = n.leaving ? hi - w - k : lo + k;
          if (n.leaving ? x < mid : x + w > mid) break;
          xs.push(x);
        }
        const candidates = noteRows(g.bottom, this.height).flatMap((ry) => xs.map((x) => ({ x: clampInto(x, w, lo, hi), y: ry, w, h: LABEL_H })));
        const box = placer.place(candidates);
        if (box === null) continue;
        out.push({ box, text, color: n.a.color, dim: n.a.dim, seq: 0, flight: n.a.send, border: null, bold: false, size: CHIP_FONT, edge: true, row: true, tip: n.leaving ? n.a.destTip : n.a.originTip });
        if (text !== n.text) this.noteTitles.push({ box, text: n.text });
        break;
      }
    }
    return out;
  }

  /**
   * What the note under (x, y) stands for, in full, for the canvas's tooltip: every kind of note has one (a hidden
   * labels note names the labels it leaves out). Null where no note is.
   */
  noteTipAt(x: number, y: number): string | null {
    return this.chips.find((t) => t.tip !== undefined && x >= t.box.x && x <= t.box.x + t.box.w && y >= t.box.y && y <= t.box.y + t.box.h)?.tip ?? null;
  }

  /** The whole text of a note drawn in its short form under (x, y); null when none is there. */
  noteTitleAt(x: number, y: number): string | null {
    return this.noteTitles.find((t) => x >= t.box.x && x <= t.box.x + t.box.w && y >= t.box.y && y <= t.box.y + t.box.h)?.text ?? null;
  }

  /** The x of the middle of an arrow's part inside the plot, or null when none of it is. */
  private visibleMid(a: ArrowLabel, g: Geometry): number | null {
    const lo = Math.max(g.gutter, Math.min(a.x0, a.x1));
    const hi = Math.min(g.right, Math.max(a.x0, a.x1));
    return hi < lo ? null : (lo + hi) / 2;
  }

  /**
   * Labels that found no room, summarised per cluster in the note row ("3
   * labels hidden, zoom in"), so a dense burst never reads as fewer messages
   * than it holds; its tooltip names them. A note that finds no room either
   * is left out; the departure board and the step list carry the same content.
   */
  private placeSummaries(g: Geometry, p: TimelinePalette, missed: readonly Missed[], placer: LabelPlacer, tiny: boolean): PlacedText[] {
    const out: PlacedText[] = [];
    const font = `600 ${CHIP_FONT}px ${p.font}`;
    this.summaryNotes = [];
    // Where each cluster's note goes: under the cluster, else the nearest free place along the first row, then the
    // second. Two notes that would land side by side (the row pushed one along) are one note,
    // so the places are tried first and the clusters merged until none abut.
    const spot = (c: { x: number; n: number }, taken: readonly Box[]): { box: Box; text: string } | null => {
      // One wording; a shorter one only in the last pass, where the row has no room for it
      // whole, so the labels left out are still counted (docs/STATUS.md, known limitations).
      const whole = hiddenNote(c.n);
      for (const text of tiny ? [whole, `${String(c.n)} hidden`] : [whole]) {
        const w = this.textWidth(text, font) + 8;
        for (const ry of noteRows(g.bottom, this.height)) {
          const row: Box[] = [];
          for (let x = g.gutter + 2; x + w <= g.right - 2; x += 4) row.push({ x, y: ry, w, h: LABEL_H });
          row.sort((a, b) => Math.abs(a.x + w / 2 - c.x) - Math.abs(b.x + w / 2 - c.x));
          const box = row.find((b) => placer.fits(b) && !taken.some((t) => overlaps(t, b, NOTE_GAP_PX)));
          if (box !== undefined) return { box, text };
        }
      }
      return null;
    };
    let clusters = summaryClusters(missed);
    let spots: ({ box: Box; text: string } | null)[] = [];
    for (;;) {
      spots = [];
      for (const c of clusters) spots.push(spot(c, spots.flatMap((b) => (b === null ? [] : [b.box]))));
      const boxes = spots.map((b) => b?.box ?? null);
      const i = boxes.findIndex((b, k) => k > 0 && b !== null && boxes.slice(0, k).some((a) => a !== null && Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w) < SUMMARY_APART_PX));
      if (i < 1) break;
      // Merged into the cluster before it, its names after that cluster's.
      const a = clusters[i - 1];
      const b = clusters[i];
      if (a === undefined || b === undefined) break;
      const merged = { x: (a.x * a.n + b.x * b.n) / (a.n + b.n), n: a.n + b.n, names: [...a.names, ...b.names] };
      clusters = [...clusters.slice(0, i - 1), merged, ...clusters.slice(i + 1)];
    }
    clusters.forEach((c, i) => {
      const at = spots[i];
      const box = at === null || at === undefined ? null : placer.place([at.box]);
      if (box === null || at === null || at === undefined) return;
      const tip = `No room here for ${c.n === 1 ? "this label" : `these ${String(c.n)} labels`}: ${c.names.join("; ")}. Zoom in to see them, or read the departure board and the step list.`;
      out.push({ box, text: at.text, color: p.textDim, dim: false, seq: 0, border: p.textDim, bold: false, size: CHIP_FONT, tip });
      this.summaryNotes.push({ box, names: c.names });
    });
    return out;
  }

  /** The hidden-labels notes of the last frame: where each is, and the names it leaves out. */
  get unlabelledNotes(): readonly { readonly box: Box; readonly names: readonly string[] }[] {
    return this.summaryNotes;
  }

  /**
   * With all traffic shown, how many of the other payments' messages are
   * drawn faint behind the selected one: "38 faint messages of 3 other
   * payments", at every desktop width, so the dimmed
   * lines read as traffic and the toggle as working; in one wording only.
   */
  private placeOthersNote(g: Geometry, p: TimelinePalette, placer: LabelPlacer): PlacedText[] {
    const o = this.others;
    if (o === null) return [];
    const font = `600 ${CHIP_FONT}px ${p.font}`;
    const msgs = `${String(o.messages)} faint ${o.messages === 1 ? "message" : "messages"}`;
    // Messages of no payment (a node's own traffic) alone are other traffic.
    const payments = o.payments === 0 ? "other traffic" : `${String(o.payments)} other ${o.payments === 1 ? "payment" : "payments"}`;
    const tip = `The faint lines are ${msgs.replace(" faint", "")} of ${payments}, drawn behind the selected payment.`;
    for (const text of [`${msgs} of ${payments}`]) {
      const w = this.textWidth(text, font) + 8;
      const candidates: Box[] = [];
      for (const y of noteRows(g.bottom, this.height)) for (let x = g.right - 2 - w; x >= g.gutter + 2; x -= 8) candidates.push({ x, y, w, h: LABEL_H });
      const box = placer.place(candidates);
      if (box !== null) return [{ box, text, color: p.textDim, dim: false, seq: 0, border: null, bold: false, size: CHIP_FONT, tip }];
    }
    return [];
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
    past: { after: boolean; before: boolean } | null = null,
    tiny = false,
  ): PlacedText[] {
    const p = v.palette;
    const font = `600 ${CHIP_FONT}px ${p.font}`;
    const out: PlacedText[] = [];
    // The playhead's line runs through the row: a note with no room at its end of the row (the line there) moves
    // past the line, inward, once the break notes have their places (`past` says which notes are still to place).
    const head = this.x(g, v.playheadNs);
    const note = (texts: readonly string[], right: boolean, seq: number, tip: string) => {
      if (past !== null && !(right ? past.after : past.before)) return;
      for (const text of texts) {
        const w = this.textWidth(text, font) + 8;
        const x = past === null ? (right ? g.right - 2 - w : g.gutter + 2) : right ? head - 4 - w : head + 4;
        if (x < g.gutter + 2 || x + w > g.right - 2) continue;
        // In the row under the lanes.
        const box = placer.place(noteRows(g.bottom, this.height).map((ry) => ({ x, y: ry, w, h: LABEL_H })));
        if (box !== null) {
          out.push({ box, text, color: p.text, dim: false, seq, border: p.textDim, bold: false, size: CHIP_FONT, tip });
          return;
        }
      }
    };
    const after = outside.after;
    const last = after.at(-1);
    if (last !== undefined) {
      const n = `${String(after.length)} more`;
      const until = formatAxisPoint(m.timeOf(last), g.runEnd);
      const forms = [`${n} ${eventsWord(after.length)}, until ${until} →`, `${n}, until ${until} →`, `${n} ${eventsWord(after.length)} →`, `${n} →`];
      const tip = `${String(after.length)} more ${eventsWord(after.length)} of this payment past the right edge, the last at ${until}. Click to go to the first of them.`;
      // The short forms leave room in the row for the break notes and the hidden-labels ones.
      note(compact ? forms.slice(3) : forms, true, after[0] ?? 0, tip);
    }
    const before = outside.before;
    const first = before[0];
    if (first !== undefined) {
      const n = `${String(before.length)} earlier`;
      const from = formatAxisPoint(m.timeOf(first), g.runEnd);
      const forms = [`← ${n} ${eventsWord(before.length)}, from ${from}`, `← ${n}, from ${from}`, `← ${n} ${eventsWord(before.length)}`, `← ${n}`];
      const tip = `${String(before.length)} earlier ${eventsWord(before.length)} of this payment past the left edge, the first at ${from}. Click to go to the last of them.`;
      note(tiny ? [`← ${String(before.length)}`] : compact ? forms.slice(3) : forms, false, before.at(-1) ?? 0, tip);
    }
    return out;
  }

  /**
   * Under each axis break in view, how much time it cuts out of the axis:
   * "2.00 s idle", or "2.99 s, 2 timers fired" when the selected payment's
   * timers fire in it (a break holds no other event of the payment), or
   * "switch down, 0.027 s cut" when it cuts an outage (the band's own label
   * says how long the whole outage lasts: "switch down for 0.036 s").
   * Placed after the edge notes and before the summaries, so a break is
   * explained whenever the row has room.

   */
  private placeBreakNotes(g: Geometry, v: TimelineViewState, breaks: readonly { readonly b: AxisBreak; readonly x0: number; readonly x1: number }[], placer: LabelPlacer): PlacedText[] {
    const p = v.palette;
    const font = `600 ${CHIP_FONT}px ${p.font}`;
    // Every break of the axis in one unit and precision, so their notes compare at a glance.
    const all = g.warp.breaks;
    const spans = formatSpans(all.map((b) => b.to - b.from), g.runEnd);
    // What a break holds of the payment: its timers, or in a freeze-frame every event off the chain (paymentLayer).
    const chain = this.labelMode(v) === "chain" ? v.chain : null;
    const held = (v.paymentEvents ?? []).filter((q) => (chain === null ? this.model?.decoder.kind(q) === EventKind.EvTimer : !chain.has(q))).map((q) => this.model?.timeOf(q) ?? 0);
    // What the break holds: in a freeze-frame the payment's events off the chain, else its timers firing (a retry, a
    // status poll, or a deadline: nothing else of the payment happens in a break).
    const counted = (n: number) => (n === 0 ? "" : chain !== null ? `, ${String(n)} other ${eventsWord(n)}` : `, ${String(n)} ${n === 1 ? "timer" : "timers"} fired`);
    const held1 = (n: number) => (chain !== null ? `${String(n)} ${eventsWord(n)} off the chain` : `${String(n)} of the payment's ${n === 1 ? "timer fires" : "timers fire"}`);
    const fulls = new Set<string>();
    const place = (order: typeof breaks, pl: LabelPlacer): PlacedText[] => {
      const out: PlacedText[] = [];
      for (const { b, x0, x1 } of order) {
        const span = spans[all.indexOf(b)] ?? formatAxisSpan(b.to - b.from, g.runEnd);
        const n = held.filter((t) => t > b.from && t < b.to).length;
        // A break that cuts a node's outage names it, never "idle": the band beside it may be too narrow for its name.
        // It says how much of the outage it cuts out of the axis; the band's label says how
        // long the whole outage lasts, so the two never give one outage two lengths.
        const down = this.outageIn(b);
        // One wording per kind of note: "0.079 s idle", "0.45 s, 2 timers fired", "switch
        // down, 0.027 s cut". Only where the row has no room for it anywhere within reach of its break (the playhead's
        // line and the other notes take the rest), a shorter form: the span alone, or the outage alone.
        const full = down !== null ? `${down} down, ${span} cut${counted(n)}` : n === 0 ? `${span} idle` : `${span}${counted(n)}`;
        fulls.add(full);
        const forms = down === null ? [full, span] : [full, `${down} down, ${span} cut`, `${down} down`];
        const tip = `${span} of the time axis is cut out here${n === 0 ? ", with nothing of the payment in it" : `: ${held1(n)} in it, and nothing else`}${down === null ? "" : `; ${down} is down through it (the band shows the whole outage)`}.`;
        for (const text of [...new Set(forms)]) {
          const w = this.textWidth(text, font) + 8;
          // Under the break, else the nearest free place along the row (the playhead's line and the other notes
          // may hold the place under it), then the next row.
          const mid = (x0 + x1) / 2;
          const candidates = noteRows(g.bottom, this.height).flatMap((y) => {
            const row: Box[] = [];
            for (let x = g.gutter + 2; x + w <= g.right - 2; x += 4) if (Math.abs(x + w / 2 - mid) <= BREAK_NOTE_REACH * w) row.push({ x, y, w, h: LABEL_H });
            return row.sort((a, c) => Math.abs(a.x + w / 2 - mid) - Math.abs(c.x + w / 2 - mid));
          });
          const box = pl.place(candidates);
          if (box !== null) {
            out.push({ box, text, color: p.textDim, dim: false, seq: 0, border: null, bold: false, size: CHIP_FONT, breakNote: true, tip });
            break;
          }
        }
      }
      return out;
    };
    // Left to right, else right to left where that gives more notes their whole wording: a note may hold the place
    // the next one needs.
    const whole = (notes: readonly PlacedText[]) => notes.filter((t) => fulls.has(t.text)).length;

    const forward = place(breaks, placer.clone());
    if (whole(forward) < breaks.length) {
      const backward = place([...breaks].reverse(), placer.clone());
      if (whole(backward) > whole(forward)) return place([...breaks].reverse(), placer);
    }
    return place(breaks, placer);
  }

  /** The name of a node on a lane in view that is down through part of an axis break, or null. */
  private outageIn(b: AxisBreak): string | null {
    const m = this.model;
    if (m === null) return null;
    for (const c of m.crashes) {
      if (this.lane(c.node) < 0) continue;
      const start = m.timeOf(c.start);
      const end = c.end > m.length ? Infinity : m.timeOf(c.end);
      if (start < b.to && end > b.from) return nodeName(c.node);
    }
    return null;
  }

  /** The arrows in view and the violation lines, as soft obstacles for labels. */
  private obstacles(g: Geometry, m: TimelineModel, events: readonly number[], geos: readonly Piece[], breaks: readonly { readonly x0: number; readonly x1: number }[], downs: readonly Box[]): Avoid {
    const segments = geos.length <= SEGMENT_BUDGET ? geos : [];
    const lines: number[] = [];
    if (events.length <= LABEL_BUDGET * 2) {
      for (const s of events) if (m.decoder.kind(s) === EventKind.EvViolation) lines.push(this.x(g, m.timeOf(s)));
    }
    const near = (x: number, y: number, at: { readonly x: number; readonly y: number }) => Math.abs(x - at.x) <= CHIP_REACH_PX && Math.abs(y - at.y) <= CHIP_REACH_PX;
    const mine = (seg: Piece, at: { readonly x: number; readonly y: number } | undefined) => at !== undefined && (near(seg.x0, seg.y0, at) || near(seg.x1, seg.y1, at));
    // A zigzag edge runs ZIGZAG_HALF either side of its line, 2 px inside the break.
    const onBreak = (b: Box) => breaks.some((k) => b.x < k.x1 - 2 + ZIGZAG_HALF + BREAK_CLEAR_PX && b.x + b.w > k.x0 + 2 - ZIGZAG_HALF - BREAK_CLEAR_PX);
    // The arrows by the columns of the plot they span, so a box or a line is checked only against arrows near it.
    const columns = new Map<number, Piece[]>();
    const col = (x: number) => Math.floor(x / OBSTACLE_COLUMN_PX);
    for (const seg of segments) {
      for (let c = col(Math.min(seg.x0, seg.x1)); c <= col(Math.max(seg.x0, seg.x1)); c++) {
        const list = columns.get(c);
        if (list === undefined) columns.set(c, [seg]);
        else list.push(seg);
      }
    }
    const nearby = (x0: number, x1: number, test: (seg: Piece) => boolean) => {
      for (let c = col(Math.min(x0, x1)); c <= col(Math.max(x0, x1)); c++) {
        for (const seg of columns.get(c) ?? []) if (test(seg)) return true;
      }
      return false;
    };
    return {
      crossesArrow: (b, own, at) => nearby(b.x, b.x + b.w, (seg) => seg.send !== own && !mine(seg, at) && segmentHitsBox(seg, b)),
      lineCrosses: (l, own) => nearby(l.x0, l.x1, (seg) => seg.send !== own && segmentsCross(seg, l)),
      // The violation's line, and the zigzags of the axis breaks: a label there would read as cut.
      onLine: (b) => lines.some((x) => x > b.x - 3 && x < b.x + b.w + 3) || onBreak(b),
      onViolation: (b) => lines.some((x) => x > b.x - 3 && x < b.x + b.w + 3),
      onBreak,
      foreignBand: (b, own) => downs.some((d) => overlaps(b, d) && !own.some((p) => entersBand(p, d))),
    };
  }

  /**
   * Draws one message. Its arrow runs from the sender's lane to the
   * receiver's, with a gap where it passes the line of a lane it does not
   * touch. An arrow that crosses an axis break stays one arrow: solid in the
   * segments, dashed across each break, and its label names how long it was
   * in flight. An arrow that leaves or enters the window ends at the edge on
   * the lane of its other end (flightGeometry), broken there, and noted with
   * where and when its other end is. A lost message's
   * cross sits in its destination's lane, and a delayed message's clock near
   * its sender, so neither reads as part of a lane in between.
   */
  private drawFlight(v: TimelineViewState, m: TimelineModel, geo: FlightGeo, g: Geometry, marks: Box[] | null): ArrowLabel {
    const ctx = this.ctx;
    const p = v.palette;
    const d = m.decoder;
    const i = geo.i;
    const send = m.flightSend[i] ?? 0;
    const end = m.flightEnd[i] ?? 0;
    const status = (m.flightStatus[i] ?? 0) as FlightStatus;
    const text = v.traffic.message(i);
    const reply = text.reply;
    const onChain = v.chain !== null && v.chain.has(send) && (v.chain.has(end) || end > m.length);
    const signal = reply && status === FlightStatus.Delivered && text.aspect !== "dark" ? p.aspects[text.aspect] : null;
    const color = onChain ? p.highlight : (signal ?? colorFor(p, status));
    const alpha = onChain ? 1 : this.alpha(v, send);
    const { x0, y0, x1, y1 } = geo;
    const lost = status === FlightStatus.Dropped;
    const span = Math.abs(geo.b - geo.a);
    const stopAt = lost ? lostStop(geo) : 1;
    const dx = x1 - x0;
    const len = Math.max(1, Math.hypot(dx, y1 - y0));
    const at = (f: number) => ({ x: x0 + dx * f, y: y0 + (y1 - y0) * f });
    const fAtX = (x: number) => (dx === 0 ? 0 : (x - x0) / dx);
    // Where the arrow passes the lines of the lanes between its ends, as fractions of its length.
    const passes: number[] = [];
    for (let k = Math.min(geo.a, geo.b) + 1; k < Math.max(geo.a, geo.b); k++) passes.push((this.laneY(g, k) - y0) / (y1 - y0));
    passes.sort((a, b) => a - b);
    const gapF = LANE_GAP_PX / len;
    // The part drawn, as fractions of the line, and where an open end at the window's edge is broken: there
    // the line already ends at the edge, on the lane of the message's other end (flightGeometry).
    const leaveAt = geo.leaves ? 1 : null;
    const arriveAt = geo.arrives ? 0 : null;
    const lo = 0;
    const hi = geo.leaves ? 1 : stopAt;
    const tEnd = end > m.length ? m.endNs : m.timeOf(end);
    // The breaks the message crosses, as fractions of the arrow: dashed there.
    const crossed = g.warp.breaks.filter((b) => b.from >= m.timeOf(send) && b.to <= tEnd);
    const dashes = crossed.map((b) => [fAtX(this.x(g, b.from)), fAtX(this.x(g, b.to))] as const);
    ctx.globalAlpha = alpha;
    const pieces: Piece[] = [];
    if (hi > lo) {
      const pa = at(lo);
      const pb = at(hi);
      if (Math.max(pa.x, pb.x) >= g.gutter - 2 && Math.min(pa.x, pb.x) <= this.width) pieces.push({ send, end, x0: pa.x, y0: pa.y, x1: pb.x, y1: pb.y });
    }
    // The runs drawn solid, and those across a break, dashed; each with gaps where it passes another lane.
    const solid: [number, number][] = [];
    const across: [number, number][] = [];
    let from = lo;
    for (const [a, b] of dashes) {
      if (b <= lo || a >= hi) continue;
      solid.push([from, Math.max(from, a)]);
      across.push([Math.max(lo, a), Math.min(hi, b)]);
      from = Math.min(hi, b);
    }
    solid.push([from, hi]);
    const stroke = (runs: readonly (readonly [number, number])[]) => {
      ctx.beginPath();
      for (const [a, b] of runs) {
        if (b <= a) continue;
        let f0 = a;
        for (const f of passes) {
          if (f - gapF <= f0 || f + gapF >= b) continue;
          ctx.moveTo(at(f0).x, at(f0).y);
          ctx.lineTo(at(f - gapF).x, at(f - gapF).y);
          f0 = f + gapF;
        }
        ctx.moveTo(at(f0).x, at(f0).y);
        ctx.lineTo(at(b).x, at(b).y);
      }
      ctx.stroke();
    };
    const width = onChain ? 2.5 : 1.5;
    const dash = status === FlightStatus.Undelivered ? [1, 3] : reply ? [6, 3] : [];
    if (onChain) {
      // The chain's arrows carry a dark halo, so the highlight reads on either theme and over other lines.
      ctx.strokeStyle = p.halo;
      ctx.lineWidth = width + 3;
      ctx.setLineDash(dash);
      stroke(solid);
    }
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = width;
    ctx.setLineDash(dash);
    stroke(solid);
    this.strokeOf.set(send, { color, width, alpha });
    // Across a break: dashes long enough to read as a dashed line over the break's few pixels, with no halo, so the
    // arrow reads as cut there.
    ctx.lineWidth = Math.max(1, width - 0.5);
    ctx.setLineDash(ACROSS_DASH);
    stroke(across);
    ctx.setLineDash([]);
    ctx.lineWidth = width;
    const angle = Math.atan2(y1 - y0, dx);
    const mark = (x: number, y: number, r: number) => marks?.push({ x: x - r, y: y - r, w: 2 * r, h: 2 * r });
    const e = at(stopAt);
    // The arrow's last HEAD_ZONE_PX, from the tip of its (last) arrowhead back, is an obstacle for every label, chip
    // and step badge, in boxes along it.
    const head = (back: number) => {
      const tip = { x: x1 - back * Math.cos(angle), y: y1 - back * Math.sin(angle) };
      for (let k = HEAD_STEP_PX / 2; k < HEAD_ZONE_PX; k += HEAD_STEP_PX) mark(tip.x - k * Math.cos(angle), tip.y - k * Math.sin(angle), HEAD_HALF_PX);
      this.heads.push({ x0: x1, y0: y1, x1: tip.x - HEAD_ZONE_PX * Math.cos(angle), y1: tip.y - HEAD_ZONE_PX * Math.sin(angle) });
    };
    if (!geo.leaves) {
      switch (status) {
        case FlightStatus.Dropped:
          cross(ctx, e.x, e.y, 4.5);
          this.ghost(e.x, e.y, x1, y1, alpha);
          mark(e.x, e.y, 6);
          this.faultMarks.push({ send, x: e.x, y: e.y });
          break;
        case FlightStatus.Duplicate:
          arrowHead(ctx, x1, y1, angle, !reply);
          arrowHead(ctx, x1 - 7 * Math.cos(angle), y1 - 7 * Math.sin(angle), angle, !reply);
          head(7);
          break;
        case FlightStatus.Delayed:
        case FlightStatus.Undelivered:
        case FlightStatus.Delivered:
          arrowHead(ctx, x1, y1, angle, status !== FlightStatus.Undelivered && !reply);
          head(0);
          break;
      }
    }
    // The part of the arrow near its sender: up to the first break it crosses, inside the plot;
    // the whole arrow in view when that part is too short to hold a label beside it.
    const firstCut = dashes.find(([a, b]) => b > lo && a < hi)?.[0] ?? hi;
    const nearLo = Math.max(lo, fAtX(g.gutter));
    const viewHi = Math.max(nearLo, Math.min(hi, fAtX(g.right)));
    const cutHi = Math.max(nearLo, Math.min(firstCut, viewHi));
    // At most NEAR_REACH_PX along the arrow from where it comes into view, so a long arrow's label reads as its own.
    const nearHi = Math.min((cutHi - nearLo) * len < NEAR_PART_PX ? viewHi : cutHi, nearLo + NEAR_REACH_PX / len);
    // A delayed message's clock sits near its sender, on that part of the arrow.
    if (status === FlightStatus.Delayed && nearHi > nearLo) this.delayClock(g, geo, at, nearLo, nearHi, len, p, mark, send);
    for (const b of [leaveAt === null ? null : at(leaveAt), arriveAt === null ? null : at(arriveAt)]) {
      if (b === null || b.x < g.gutter - 4 || b.x > g.right + 4) continue;
      this.breakMark(b.x, b.y, angle, color, p.bg);
      mark(b.x, b.y, 6);
    }
    ctx.globalAlpha = 1;
    const name = text.name;
    // A burst of identical retries drawn as this one arrow (retryBursts).
    const repeated = this.repeats.get(send) ?? 1;
    const times = repeated > 1 ? ` ×${String(repeated)}` : "";
    // A message that passes a lane on its way, or is lost, names where it was going; so does one to the client.
    const peer = d.peer(send);
    const to = peer === NodeID.NodeClient ? " to client" : lost || span >= 2 ? ` to ${nodeName(peer)}` : "";
    const arrives = status === FlightStatus.Undelivered ? "never delivered" : formatAxisPoint(tEnd, g.runEnd);
    const reordered = m.isReordered(i);
    const fault = reordered ? REORDERED_SUFFIX : faultSuffix[status];
    const flight = crossed.length > 0 && status !== FlightStatus.Undelivered ? flightNote(status, reordered, tEnd - m.timeOf(send), g.runEnd) : null;
    const suffix = flight === null ? fault : `, ${flight}`;
    const la = at(nearLo);
    const lb = at(nearHi);
    return {
      send,
      end,
      onChain,
      pieces,
      bands: [this.laneBand(g, geo.a), this.laneBand(g, geo.b)],
      dest: leaveAt === null ? null : `${name} to ${nodeName(peer)}, ${arrives}`,
      destAt: leaveAt === null ? null : at(leaveAt),
      destTip: `${name} runs on past the right edge to ${nodeName(peer)}: ${status === FlightStatus.Undelivered ? "it is never delivered" : `it arrives at ${arrives}`}.`,
      originTip: `${name} comes in from past the left edge: ${nodeName(d.node(send))} sent it at ${formatAxisPoint(m.timeOf(send), g.runEnd)}.`,
      origin: arriveAt === null ? null : `${name} from ${nodeName(d.node(send))}, ${formatAxisPoint(m.timeOf(send), g.runEnd)}`,
      originAt: arriveAt === null ? null : at(arriveAt),
      // The message's forms (MessageText) with where it goes and its fate. A lost message names where it was going
      // in its short form too, its arrow ending short of the receiver. Shorter, the name keeps its fault
      // ("CancelReply (delayed)") before it is the name alone.
      full: to === "" && suffix === "" && times === "" ? text.full : `${text.full}${to}${suffix}${times}`,
      short: !lost && suffix === "" && times === "" ? text.short : `${text.short}${lost ? to : ""}${suffix}${times}`,
      faulted: fault === "" && times === "" ? name : `${name}${fault}${times}`,
      bare: times === "" ? name : `${name}${times}`,
      color: onChain ? p.text : status === FlightStatus.Delivered ? p.text : color,
      dim: alpha < 1,
      x0: la.x,
      y0: la.y,
      x1: lb.x,
      y1: lb.y,
    };
  }

  /**
   * A delayed message's clock, on the part of its arrow from `startF` to
   * `endF` (fractions of the arrow): near the sender, in the lane of the
   * sender or the receiver, never on a lane the message passes. When that
   * part lies only in lanes the message passes, the clock is left out; the
   * label still says "delayed".
   */
  private delayClock(
    g: Geometry,
    geo: FlightGeo,
    at: (f: number) => { x: number; y: number },
    startF: number,
    endF: number,
    len: number,
    p: TimelinePalette,
    mark: (x: number, y: number, r: number) => void,
    send: number,
  ): void {
    const own = (f: number, inset: number) => {
      const y = at(f).y;
      return [geo.a, geo.b].some((lane) => {
        const band = this.laneBand(g, lane);
        return y >= band.top + inset && y <= band.bottom - inset;
      });
    };
    const step = 4 / len;
    const scan = (inset: number) => {
      for (let k = startF; k <= endF; k += step) if (own(k, inset)) return k;
      return null;
    };
    const preferred = endF - startF > (2.5 * CLOCK_PX) / len ? startF + CLOCK_PX / len : (startF + endF) / 2;
    const f = own(preferred, 4) ? preferred : (scan(4) ?? scan(0));
    if (f === null) return;
    const c = at(f);
    clock(this.ctx, c.x, c.y, 5, p.bg);
    this.clocks.push(c);
    mark(c.x, c.y, 6);
    this.faultMarks.push({ send, x: c.x, y: c.y });
  }

  /** Two short strokes across an arrow with a gap between them: the arrow continues elsewhere. */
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

  /** Whether a label box lies in the lanes of its message: its middle inside the sender's or the receiver's lane. */
  private inBands(b: Box, bands: readonly Extent[]): boolean {
    const cy = b.y + b.h / 2;
    return bands.some((e) => cy >= e.top && cy <= e.bottom);
  }

  /**
   * A label for one arrow, on the part of it near its sender: along it or
   * beside it, else at most LEADER_MAX_PX away with a leader line to its
   * nearest point that crosses no other arrow. Never on another arrow, a
   * glyph, or another label; null when no such place is free. The places
   * clear of the arrows and lines are worked out once per frame (`memo`);
   * each layout only checks them against the labels placed so far.
   */
  private placeArrowLabel(v: TimelineViewState, a: ArrowLabel, placer: LabelPlacer, avoid: Avoid, twin: (b: Box, text: string) => boolean, memo: Map<string, Iterable<Spot>>, head: Box | null = null): PlacedText | null {
    // The places off the arrow are worked out only when none beside it is free; over the playhead's line last.
    const passes = head === null ? ([[false, null], [true, null]] as const) : ([[false, null], [true, null], [false, head], [true, head]] as const);
    for (const [leader, except] of passes) {
      const key = `${String(a.send)}|${a.full}|${String(leader)}`;
      let spots = memo.get(key);
      if (spots === undefined) {
        spots = leader ? this.leaderForms(v, a, avoid) : this.arrowSpots(v, a, avoid);
        memo.set(key, spots);
      }
      for (const spot of spots) {
        if (!placer.fits(spot.box, except) || twin(spot.box, spot.text)) continue;
        placer.block(spot.box);
        return { box: spot.box, text: spot.text, color: a.color, dim: a.dim, seq: 0, flight: a.send, border: null, bold: true, size: ARROW_FONT, leader: spot.leader };
      }
    }
    return null;
  }

  /** The labels' blockers for arrow `a`: the other arrows, and the lines a label keeps off. */
  private labelBlocked(a: ArrowLabel, avoid: Avoid): (b: Box) => boolean {
    // Along its own arrow's span: a label that starts before its sender reads as the label of what
    // arrives there, so it starts no more than SPAN_SLACK_PX left of the arrow's start and before its end. A
    // phone's canvas labels one arrow alone, so there the label may end at the arrow's start, and
    // cross an axis break: a short arrow by the plot's edge or a break keeps its label.
    const phone = this.width < NARROW;
    const xs = a.pieces.flatMap((p) => [p.x0, p.x1]);
    const lo = Math.min(...xs) - SPAN_SLACK_PX;
    const hi = Math.max(...xs) + SPAN_SLACK_PX;
    const early = phone ? (b: Box) => b.x + b.w < lo : (b: Box) => b.x < lo;
    // In the axis segment where the arrow starts, or comes into view, never across a break: a
    // label in the next segment reads as a message of another time.
    const seg = phone ? { from: gutterFor(this.width), to: this.width - RIGHT_PAD } : this.segmentAt(a.x0);
    return (b: Box) => early(b) || b.x > hi || b.x < seg.from || b.x + b.w > seg.to || avoid.onLine(b) || avoid.crossesArrow(b, a.send) || avoid.foreignBand(b, a.pieces);
  }

  /** The stretch of the plot between the axis breaks of the last frame that holds canvas x: from and to in canvas x. */
  private segmentAt(x: number): { from: number; to: number } {
    let from = gutterFor(this.width);
    let to = this.width - RIGHT_PAD;
    for (const b of this.breakSpans) {
      if (b.x1 <= x + 0.5) from = Math.max(from, b.x1);
      else if (b.x0 >= x - 0.5) to = Math.min(to, b.x0);
    }
    return { from, to };
  }

  /**
   * Places off arrow `a` with a leader: the short name, then the name alone.
   * Worked out as far as they are read (LazyList): the first that fits is
   * usually near the front.
   */
  private leaderForms(v: TimelineViewState, a: ArrowLabel, avoid: Avoid): Iterable<Spot> {
    const font = `600 ${ARROW_FONT}px ${v.palette.font}`;
    // What the places depend on is read now, from this frame: only the search is put off.
    const forms = shorter(a).map((text) => ({ text, w: this.textWidth(text, font) + ARROW_PILL_PAD, blocked: this.labelBlocked(a, avoid) }));
    return new LazyList(forms.map(({ text, w, blocked }) => () => this.leaderSpots(a, text, w, avoid, blocked)));
  }

  /**
   * The places for an arrow's label beside it that keep off the other
   * arrows and the lines, best first: the full name, then the short, and on
   * then on the arrow itself.
   */
  private arrowSpots(v: TimelineViewState, a: ArrowLabel, avoid: Avoid): Spot[] {
    const font = `600 ${ARROW_FONT}px ${v.palette.font}`;
    const out: Spot[] = [];
    const dx = a.x1 - a.x0;
    const blocked = this.labelBlocked(a, avoid);
    // A place that starts left of the arrow's start is moved right to start there (labelBlocked), but on a phone.
    const start = this.width < NARROW ? -Infinity : Math.min(...a.pieces.map((p) => p.x0)) - SPAN_SLACK_PX + 1;

    const add = (box: Box, text: string) => {
      // Never on a lane the message does not touch.
      const b = box.x < start ? { ...box, x: start } : box;
      if (this.inBands(b, a.bands) && !blocked(b) && !out.some((o) => o.text === text && o.box.x === b.x && o.box.y === b.y)) out.push({ box: b, text });
    };
    for (const text of a.full === a.short ? [a.full] : [a.full, a.short]) {
      const w = this.textWidth(text, font) + ARROW_PILL_PAD;
      for (const f of [0.5, 0.3, 0.7, 0.15, 0.85, 0, 1]) {
        const cx = a.x0 + dx * f;
        const cy = a.y0 + (a.y1 - a.y0) * f;
        for (const c of [
          { x: cx - w / 2, y: cy - LABEL_H - 3 },
          { x: cx - w / 2, y: cy + 3 },
          { x: cx + 4, y: cy - LABEL_H / 2 },
          { x: cx - w - 4, y: cy - LABEL_H / 2 },
          { x: cx + 12, y: cy - LABEL_H / 2 },
          { x: cx - w - 12, y: cy - LABEL_H / 2 },
        ]) {
          add({ ...c, w, h: LABEL_H }, text);
        }
      }
    }
    // Then beside its ends, clear of their dots and of the arrowhead's last HEAD_ZONE_PX: a
    // label right of a dot, above or below the arrow, where the places across the arrow are taken.
    for (const text of a.full === a.short ? [a.full] : [a.full, a.short]) {
      const w = this.textWidth(text, font) + ARROW_PILL_PAD;
      for (const f of [0, 1]) {
        const cx = a.x0 + dx * f + DOT_OUTER_PX + 2;
        const cy = a.y0 + (a.y1 - a.y0) * f;
        add({ x: cx, y: cy + DOT_OUTER_PX, w, h: LABEL_H }, text);
        add({ x: cx, y: cy - DOT_OUTER_PX - LABEL_H, w, h: LABEL_H }, text);
      }
    }
    // Last, on the arrow itself: the label's background covers its own line there (on a desktop too, so a short
    // arrow in a busy burst keeps its label).
    {
      for (const text of shorter(a)) {
        const w = this.textWidth(text, font) + ARROW_PILL_PAD;
        for (const f of [0.5, 0.3, 0.7, 0.15, 0.85]) add({ x: a.x0 + dx * f - w / 2, y: a.y0 + (a.y1 - a.y0) * f - LABEL_H / 2, w, h: LABEL_H }, text);
      }
    }
    return out;
  }

  /**
   * Places for arrow `a`'s label off it, nearest first: within LEADER_MAX_PX
   * of the arrow less its ends (where other arrows meet it at the same dot),
   * each with a leader to the arrow that crosses no other arrow.
   */
  private leaderSpots(a: ArrowLabel, text: string, w: number, avoid: Avoid, blocked: (b: Box) => boolean): LazySource<{ readonly box: Box; readonly length: number }, Spot> {
    const len = Math.hypot(a.x1 - a.x0, a.y1 - a.y0);
    const k = len > 4 * LEADER_END_PX ? LEADER_END_PX / len : 0.25;
    const inner: Segment = { x0: a.x0 + (a.x1 - a.x0) * k, y0: a.y0 + (a.y1 - a.y0) * k, x1: a.x1 - (a.x1 - a.x0) * k, y1: a.y1 - (a.y1 - a.y0) * k };
    const far: { box: Box; length: number }[] = [];
    const yLo = Math.min(inner.y0, inner.y1);
    const yHi = Math.max(inner.y0, inner.y1);
    // The x of the arrow at a height, clamped to its ends.
    const xAt = (y: number) => (inner.y1 === inner.y0 ? inner.x0 : inner.x0 + ((inner.x1 - inner.x0) * (Math.max(yLo, Math.min(yHi, y)) - inner.y0)) / (inner.y1 - inner.y0));
    const row = (y: number) => {
      // Only boxes whose rows come within a leader's reach of the arrow, and only along the part of it they can reach.
      if (y > yHi + LEADER_MAX_PX || y + LABEL_H < yLo - LEADER_MAX_PX) return;
      const reachA = xAt(y - LEADER_MAX_PX);
      const reachB = xAt(y + LABEL_H + LEADER_MAX_PX);
      const lo = Math.min(reachA, reachB) - w - LEADER_MAX_PX;
      const hi = Math.max(reachA, reachB) + LEADER_MAX_PX;
      for (let x = lo; x <= hi; x += 6) {
        const box = { x, y, w, h: LABEL_H };
        const length = boxToSegmentLength(box, inner);
        if (length > 4 && length <= LEADER_MAX_PX) far.push({ box, length });
      }
    };
    for (const band of a.bands) {
      for (let y = band.top + 2; y + LABEL_H <= band.bottom - 2; y += 4) row(y);
      // And the rows that reach LANE_OVERHANG_PX past the lane's edges, the label's middle still in its lane: in a
      // short lane, a dot on the lane's line leaves less than a label's height above and below it, and two arrows
      // that meet a lane close together (a reply sent as the request arrives) leave no row between their dots.
      row(band.top - LANE_OVERHANG_PX);
      row(band.bottom + LANE_OVERHANG_PX - LABEL_H);
    }
    far.sort((p, q) => p.length - q.length);
    // A place is kept when it is not blocked and its leader crosses no other arrow: tested only when it is read.
    const keep = ({ box }: { readonly box: Box }): Spot | null => {
      if (blocked(box)) return null;
      const gap = boxToSegment(box, inner);
      return avoid.lineCrosses({ x0: gap.from.x, y0: gap.from.y, x1: gap.to.x, y1: gap.to.y }, a.send) ? null : { box, text, leader: gap.to };
    };
    return { candidates: far, keep };
  }

  /**
   * A note beside a broken end of an arrow: the message, where its other end
   * is, and when ("Credit to bank2, 2.952 s", "DebitReserve from bank2,
   * 0.090 s"). The note for a leaving stub sits towards the edge, the one
   * for an arriving stub away from it, both in the lanes of the message,
   * within a leader's reach of the arrow, as far back along it as it needs.
   * Always whole: a note without the time read as an arrival at the edge.
   */
  private placeEndNote(v: TimelineViewState, a: ArrowLabel, text: string | null, p: { readonly x: number; readonly y: number } | null, leaving: boolean, placer: LabelPlacer, avoid: Avoid): PlacedText | null {
    if (text === null || p === null) return null;
    const left = gutterFor(this.width) + 2;
    const right = this.width - RIGHT_PAD - 2;
    {
      const form = text;
      const w = this.textWidth(form, `${CHIP_FONT}px ${v.palette.font}`) + ARROW_PILL_PAD;
      const back: number[] = [];
      for (let k = 16; k <= END_NOTE_REACH_PX; k += 16) back.push(leaving ? p.x - w - k : p.x + k);
      const xs = leaving ? [p.x - w + 6, p.x - w / 2, p.x - 6, p.x - w - 8, p.x + 8, ...back] : [p.x - 6, p.x - w / 2, p.x - w + 6, p.x + 8, p.x - w - 8, ...back];
      const candidates: Box[] = [];
      // Beside the broken end, else at the edge of the nearer lane of the message when the end lies in a lane it passes.
      const edges = a.bands.flatMap((e) => [e.top + 2 - p.y, e.bottom - LABEL_H - 2 - p.y]).sort((u, w2) => Math.abs(u) - Math.abs(w2));
      for (const dy of [-LABEL_H - 6, 6, -LABEL_H / 2, -2 * LABEL_H - 8, LABEL_H + 8, -LABEL_H - 14, 14, ...edges]) {
        for (const x of xs) {
          const b = { x: clampInto(x, w, left, right), y: p.y + dy, w, h: LABEL_H };
          // Within a leader's reach of its arrow, so the note reads as that arrow's.
          const near = a.pieces.some((q) => boxToSegmentLength(b, q) <= LEADER_MAX_PX);
          if (near && this.inBands(b, a.bands)) candidates.push(b);
        }
      }
      const box = placer.placeClear(candidates, (b) => avoid.onLine(b) || avoid.crossesArrow(b, a.send) || avoid.foreignBand(b, a.pieces));
      if (box !== null) return { box, text: form, color: a.color, dim: a.dim, seq: 0, flight: a.send, border: null, bold: false, size: CHIP_FONT, edge: true, tip: leaving ? a.destTip : a.originTip };
    }
    return null;
  }

  /** Whether an event in view asks for a label of the given group (see placeEventTexts). */
  private wantsText(v: TimelineViewState, m: TimelineModel, s: number, o: Placing): boolean {
    const d = m.decoder;
    const kind = d.kind(s);
    if (kind === EventKind.EvViolation || o.which === "violation") return kind === EventKind.EvViolation && o.which === "violation";
    const fits = o.which === "states" ? kind === EventKind.EvTransition : kind === EventKind.EvTimer;
    if (!fits) return false;
    return o.mode !== "chain" || (v.chain?.has(s) ?? false);
  }

  /**
   * Places one group of event labels: the violation and state chips
   * ("states"), or timer labels ("timers"), nearest the playhead first. A
   * state chip spans its event's x, just above or below its dot; chips that
   * collide stack, one above and one below, and along a lane they keep the
   * order of their events in time. An event outside the window gets no
   * label: the edge notes count it.
   */
  private placeEventTexts(g: Geometry, v: TimelineViewState, m: TimelineModel, events: readonly number[], o: Placing): PlacedText[] {
    const d = m.decoder;
    const p = v.palette;
    const out: PlacedText[] = [];
    const font = `600 ${String(CHIP_FONT)}px ${p.font}`;
    const pos = Math.floor(v.position);
    const order = events.filter((s) => this.wantsText(v, m, s, o)).sort((a, b) => rank(d.kind(a)) - rank(d.kind(b)) || Math.abs(a - pos) - Math.abs(b - pos) || a - b);
    /** Chips placed, by lane: their event's time and seq, and their box, to keep their order in time. */
    const placed: { lane: number; t: number; seq: number; box: Box }[] = [];
    const inOrder = (lane: number, t: number, seq: number, b: Box) =>
      placed.every((c) => {
        if (c.lane !== lane) return true;
        const mid = b.x + b.w / 2;
        const cm = c.box.x + c.box.w / 2;
        const before = c.t < t || (c.t === t && c.seq < seq);
        return before ? cm <= mid : cm >= mid;
      });
    for (const s of order) {
      const kind = d.kind(s);
      const lane = this.lane(d.node(s));
      const t = m.timeOf(s);
      const x = this.x(g, t);
      if (lane < 0 || x < g.gutter || x > g.right || g.warp.breakAt(t) !== null) continue;
      const named = v.traffic.event(s);
      if (named === null) continue;
      const y = this.laneY(g, lane);
      let text = named.text;
      let color = p.text;
      let border: string | null = null;
      const bold = named.terminal;
      if (kind === EventKind.EvTransition) {
        border = named.aspect === "dark" ? laneColor(p, v.lanes[lane]) : p.aspects[named.aspect];
      } else if (kind === EventKind.EvViolation) {
        color = p.violation;
        border = p.violation;
      } else {
        const times = this.repeats.get(s) ?? 1;
        if (times > 1) text = `${named.text} ×${String(times)}`;
        color = p.textDim;
      }
      const timer = kind === EventKind.EvTimer;
      // A timer's label is italic, with a clock before its name.
      const w = this.textWidth(text, timer ? `italic ${font}` : font) + (border === null ? 4 : 10) + (timer ? TIMER_GLYPH_PX : 0);
      const chip = kind === EventKind.EvTransition;
      // A state chip spans its dot's x, just above or below it, in its lane; a timer's or the violation's
      // label sits beside its glyph.
      const rows = chip ? [y - 9 - CHIP_H, y + 9] : border === null ? [y + 9, y - 9 - CHIP_H, y - CHIP_H / 2] : [y - 8 - CHIP_H, y + 8, y + 12, y - 10 - 2 * CHIP_H, y + 10 + CHIP_H, y - 12 - 3 * CHIP_H];
      const inside = (left: number) => Math.min(x - 5, Math.max(x - w + 5, clampInto(left, w, g.gutter + 2, g.right - 2)));
      // A chip spans its dot, from its left end to its right, else sits just beside it (beside the playhead's line
      // when its event is under the playhead).
      const spans: number[] = [];
      for (let k = x - w + 13; k < x - 5; k += 8) spans.push(k);
      const beside = [x + 3, x - w - 3].map((k) => clampInto(k, w, g.gutter + 2, g.right - 2));
      const lefts = chip ? [...[x - 5, x - w + 5, x - w / 2, ...spans].map(inside), ...beside] : border === null ? [x - w / 2, x + 8, x - w - 8, x - 5, x - w + 5] : [x - 5, x + 6, x - w - 6, x - w / 2, inside(x - w / 2)];
      const band = this.laneBand(g, lane);
      const candidates: Box[] = [];
      for (const top of rows) {
        for (const left of lefts) {
          const b = { x: left, y: top, w, h: CHIP_H };
          // Its middle in its lane: a lane shorter than a chip on either side of its dot (36 px at 1366 px) lets the
          // chip reach into the next lane's edge, so it keeps its place over its dot.
          if (top + CHIP_H / 2 < band.top || top + CHIP_H / 2 > band.bottom) continue;
          if (chip && !inOrder(lane, t, s, b)) continue;
          candidates.push(b);
        }
      }
      // Last, a chip beside its dot on the lane's line, clear of the dot's glyph.
      if (chip) {
        for (const left of [x + 8, x - w - 8]) {
          const b = { x: clampInto(left, w, g.gutter + 2, g.right - 2), y: y - CHIP_H / 2, w, h: CHIP_H };
          if (inOrder(lane, t, s, b)) candidates.push(b);
        }
      }
      // Never on an arrow that does not start or end at this event, and the violation's and timers' labels
      // also keep off the violation's line.
      const at = { x, y };
      const blocked = chip ? (b: Box) => o.avoid.onBreak(b) || o.avoid.crossesArrow(b, undefined, at) : (b: Box) => o.avoid.onLine(b) || o.avoid.crossesArrow(b, undefined, at);
      const box = o.placer.placeClear(candidates, blocked);
      const miss = () => {
        o.missed.push({ x, name: text });
      };
      const dim = this.alpha(v, s) < 1;
      if (box === null && chip) {
        // A chip with no room over its dot sits nearby in its lane with a leader to the dot, as an arrow's label
        // does, once the arrows have their labels: an arrow's label goes first.
        o.later.push(() => {
          const off = this.chipLeaderSpot(g, { x, y }, w, band, o, blocked, (b) => inOrder(lane, t, s, b));
          if (off === null) {
            miss();
            return null;
          }
          placed.push({ lane, t, seq: s, box: off.box });
          return { box: off.box, text, color, dim, seq: s, border, bold, size: CHIP_FONT, leader: off.leader, timer };
        });
        continue;
      }
      if (box === null) {
        miss();
        continue;
      }
      out.push({ box, text, color, dim, seq: s, border, bold, size: CHIP_FONT, timer });
      if (chip) placed.push({ lane, t, seq: s, box });
    }
    return out;
  }

  /**
   * A place for a state chip of width w off its dot `at`, its middle in its lane's
   * band, nearest first: its leader, from the chip to just outside the dot,
   * at most LEADER_MAX_PX long and across no arrow. Placed, or null.
   */
  private chipLeaderSpot(g: Geometry, at: { readonly x: number; readonly y: number }, w: number, band: Extent, o: Placing, blocked: (b: Box) => boolean, ordered: (b: Box) => boolean): { box: Box; leader: { x: number; y: number } } | null {
    const key = `${String(at.x)},${String(at.y)},${String(w)},${String(band.top)},${String(band.bottom)},${String(g.gutter)},${String(g.right)}`;
    let places = this.chipSpots.get(key);
    if (places === undefined) {
      places = { ...chipSpotsAround(at, w, band, g.gutter + 2, g.right - 2), clear: [] };
      this.chipSpots.set(key, places);
    }
    // Neighbouring places overlap: one placed label rules out many of them (LabelPlacer.searcher).
    const fits = o.placer.searcher(places.area);
    const { spots, clear } = places;
    for (let i = 0; i < spots.length; i++) {
      const spot = spots[i];
      if (spot === undefined || !fits(spot.box) || !ordered(spot.box)) continue;
      // Whether a place is clear of the arrows and breaks depends on the scene only, not on the labels placed: each
      // layout of the frame, and the frames that reuse its places (spotMemos), test it once.
      let leader = clear[i];
      if (leader === undefined) {
        leader = blocked(spot.box) ? null : this.chipLeader(spot, at, o.avoid);
        clear[i] = leader;
      }
      if (leader === null) continue;
      o.placer.block(spot.box);
      return { box: spot.box, leader };
    }
    return null;
  }

  /** The leader from a chip's place to just outside its dot `at`, or null when it crosses an arrow. */
  private chipLeader({ box, d }: { readonly box: Box; readonly d: number }, at: { readonly x: number; readonly y: number }, avoid: Avoid): { x: number; y: number } | null {
    const near = nearestOnBox(box, at.x, at.y);
    // The leader stops just outside the dot, where the event's own arrows leave it.
    const k = CHIP_DOT_CLEAR / d;
    const leader = { x: at.x + (near.x - at.x) * k, y: at.y + (near.y - at.y) * k };
    const from = nearestOnBox(box, leader.x, leader.y);
    return avoid.lineCrosses({ x0: from.x, y0: from.y, x1: leader.x, y1: leader.y }, -1) ? null : leader;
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
      const from = nearestOnBox(b, t.leader.x, t.leader.y);
      ctx.globalAlpha = 0.7;
      ctx.strokeStyle = t.color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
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
    ctx.font = `${t.timer === true ? "italic " : ""}${t.bold || t.border === null ? 600 : 500} ${t.size}px ${p.font}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const glyph = t.timer === true ? TIMER_GLYPH_PX : 0;
    if (glyph > 0) {
      // The clock: a ring with two hands, before the timer's name.
      const cx = b.x + 2 + TIMER_GLYPH_PX / 2;
      const cy = b.y + b.h / 2;
      ctx.strokeStyle = ctx.fillStyle;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, cy, 3.5, 0, Math.PI * 2);
      ctx.moveTo(cx, cy - 2);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx + 1.8, cy);
      ctx.stroke();
    }
    ctx.fillText(t.text, b.x + glyph + (b.w - glyph) / 2, b.y + b.h / 2 + 0.5);
    ctx.textAlign = "left";
  }

  /**
   * Draws each event's glyph and records its box in `marks`, so labels keep
   * off it.
   */
  private drawEventGlyphs(g: Geometry, v: TimelineViewState, m: TimelineModel, events: readonly number[], marks: Box[] | null): number {
    this.diamonds = [];
    this.rings = [];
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
      // A timer in an axis break is behind it: the break's note counts it.
      if (x < g.gutter - 12 || x > this.width + 12 || g.warp.breakAt(m.timeOf(s)) !== null) continue;
      const y = this.laneY(g, lane);
      ctx.globalAlpha = this.alpha(v, s);
      const named = kind === EventKind.EvTransition ? v.traffic.event(s) : null;
      const accent = named === null || named.aspect === "dark" ? laneColor(p, v.lanes[lane]) : p.aspects[named.aspect];
      count++;
      this.glyph(g, v, kind, x, y, accent);
      if (kind === EventKind.EvTimer) this.clocks.push({ x, y });
      mark(x, y, kind === EventKind.EvViolation ? 20 : kind === EventKind.EvCrash || kind === EventKind.EvRestart ? 3 : 12, kind === EventKind.EvCrash || kind === EventKind.EvRestart ? this.laneH(g, lane) - 6 : kind === EventKind.EvViolation ? 20 : 12);
      if (v.focus === s) {
        ctx.globalAlpha = 1;
        ctx.strokeStyle = p.highlight;
        ctx.lineWidth = FOCUS_RING_W;
        ctx.beginPath();
        ctx.arc(x, y, FOCUS_RING_R, 0, Math.PI * 2);
        ctx.stroke();
        this.rings.push({ x, y });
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
        this.violationGlyph(p, x, y);
        this.diamonds.push({ x, y });
        break;
      case EventKind.EvCrash:
      case EventKind.EvRestart:
        ctx.fillStyle = kind === EventKind.EvCrash ? p.dropped : p.textDim;
        ctx.fillRect(x - 1, y - this.rowHAt(g, y) / 2 + 3, 2, this.rowHAt(g, y) - 6);
        break;
      case EventKind.EvSend:
        ctx.fillStyle = accent;
        ctx.fillRect(x - 1.5, y - 1.5, 3, 3);
        break;
      default:
        break;
    }
  }

  /**
   * A dot on each arrow whose message is in flight at the playhead, on the
   * line the arrow is drawn on at the playhead's x; a lost message's dot
   * stops at its cross.
   */
  private drawInFlight(g: Geometry, v: TimelineViewState, m: TimelineModel): void {
    this.dotCount = 0;
    this.flyingCount = 0;
    if (!v.inFlight || v.chain !== null) return;
    const ctx = this.ctx;
    const flights = this.flights;
    const geo = this.flightGeo;
    // The time the messages are drawn at: the playhead's event's, or on the way to the next event while playing.
    const at = Math.max(v.position, v.moving ?? v.position);
    const base = Math.floor(at);
    const share = at - base;
    const t = share === 0 && base === Math.floor(v.position) ? v.playheadNs : m.timeOf(base) + share * (m.timeOf(base + 1) - m.timeOf(base));
    const px = this.x(g, t);
    let clipped = false;
    for (const i of flights) {
      const send = m.flightSend[i] ?? 0;
      const end = m.flightEnd[i] ?? 0;
      if (!(send <= at && at < end)) continue;
      if (!this.flightGeometryInto(g, m, i, geo)) continue;
      this.flyingCount++;
      const status = (m.flightStatus[i] ?? 0) as FlightStatus;
      const span = geo.x1 - geo.x0;
      let f = span <= 0 ? 1 : (px - geo.x0) / span;
      if (status === FlightStatus.Dropped && !geo.leaves) f = Math.min(f, lostStop(geo));
      f = Math.max(0, Math.min(1, f));
      const x = geo.x0 + span * f;
      const y = geo.y0 + (geo.y1 - geo.y0) * f;
      // Labels are drawn over everything: a dot that would show on one, even at its rim, stays under it.
      if (this.underText(x, y)) continue;
      if (!clipped) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(g.gutter, RULER, g.right - g.gutter, this.height - RULER);
        ctx.clip();
        clipped = true;
      }
      ctx.globalAlpha = 1;
      ctx.fillStyle = colorFor(v.palette, status);
      ctx.strokeStyle = v.palette.bg;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      const dot = this.dots[this.dotCount] ?? { send: 0, x: 0, y: 0 };
      dot.send = send;
      dot.x = x;
      dot.y = y;
      this.dots[this.dotCount++] = dot;
    }
    if (clipped) ctx.restore();
  }

  /** Whether an in-flight dot at (x, y), with its halo, would show on a label of the frame. */
  private underText(x: number, y: number): boolean {
    const r = DOT_OUTER_PX;
    for (const c of this.chips) {
      const b = c.box;
      if (x - r < b.x + b.w && b.x < x + r && y - r < b.y + b.h && b.y < y + r) return true;
    }
    return false;
  }

  /**
   * Positions of the numbered badges of a violation explanation. A step that
   * sends or delivers a message sits on that message's arrow, a little way
   * from the event along it, so each number is on its own arrow; any other
   * step sits on its event, or, when steps crowd one place or sit on the
   * violation's diamond, on a callout row above the lane in numeric order,
   * each tied to its event by a leader line (layoutBadges). A badge on its
   * event that lies on another message's line is moved off it
   * (moveOffLines), so it never reads as part of a message it does not
   * belong to.
   */
  private layoutSteps(g: Geometry, v: TimelineViewState, m: TimelineModel, arrows: readonly ArrowLabel[]): Badge[] {
    if (v.steps === null) return [];
    const d = m.decoder;
    const points: Badge[] = [];
    const onArrows: Badge[] = [];
    const diamonds: Diamond[] = [];
    // A badge's halo reaches a pixel beyond its fill.
    const outer = BADGE_R + 1;
    const seqOf = new Map<number, number>();
    const bySend = new Map(arrows.map((a) => [a.send, a]));
    const byEnd = new Map(arrows.map((a) => [a.end, a]));
    const steps = [...v.steps].sort((a, b) => a[1] - b[1]);
    // The violation's diamonds first, so no badge on an arrow covers one.
    for (const [seq] of steps) {
      if (seq < 1 || seq > m.length || d.kind(seq) !== EventKind.EvViolation) continue;
      const lane = this.laneOrClient(d.node(seq));
      if (lane === null) continue;
      const x = this.x(g, m.timeOf(seq));
      const y = this.laneY(g, lane);
      diamonds.push({ x, y, r: VIOLATION_R });
    }
    // Round marks no badge touches: the violation's ring (drawn when it is focused, as it is in a freeze-frame) and the
    // clocks and crosses of delayed and lost messages; and the playhead's line, drawn under the badges (a
    // badge beside a delay clock reads as two badges touching over it, and a badge on the line hides the playhead).
    const discs: Disc[] = [...diamonds.map((dm) => ({ x: dm.x, y: dm.y, r: FOCUS_RING_R + FOCUS_RING_W / 2 })), ...this.faultMarks.map((f) => ({ x: f.x, y: f.y, r: FAULT_MARK_R }))];
    // The playhead's line and the violation's: both run the height of the lanes.
    const vlines = [this.x(g, v.playheadNs), ...diamonds.map((dm) => dm.x)]
      .filter((x) => x >= g.gutter && x <= g.right)
      .map((x) => ({ x: x - VLINE_HALF_PX, y: RULER, w: 2 * VLINE_HALF_PX, h: g.bottom - RULER }));
    const onLine = (x: number, y: number) => vlines.some((l) => overlaps({ x: x - outer, y: y - outer, w: 2 * outer, h: 2 * outer }, l, BADGE_GAP));
    const ownArrow = (seq: number, kind: number) => {
      const own = kind === EventKind.EvSend ? bySend.get(seq) : kind === EventKind.EvDeliver || kind === EventKind.EvDrop ? byEnd.get(seq) : undefined;
      return own === undefined ? undefined : kind === EventKind.EvSend ? own.pieces[0] : own.pieces.at(-1);
    };
    // The events of the steps that sit on their event, not on an arrow: a badge on an arrow keeps clear of them, so
    // the two never touch.
    const atEvents: { x: number; y: number }[] = [];
    for (const [seq] of steps) {
      if (seq < 1 || seq > m.length || ownArrow(seq, d.kind(seq)) !== undefined) continue;
      const lane = this.laneOrClient(d.node(seq));
      if (lane !== null) atEvents.push({ x: this.x(g, m.timeOf(seq)), y: this.laneY(g, lane) });
    }
    // Two or more such steps at one point fan out around it (layoutBadges), as far as their leaders reach: a badge on an
    // arrow keeps out of that ring, so the fan has room on both sides of the playhead's line.
    const fans: Disc[] = atEvents
      .filter((a, i) => atEvents.some((b, j) => j !== i && b.y === a.y && Math.abs(b.x - a.x) <= FAN_SPAN))
      .map((a) => ({ x: a.x, y: a.y, r: BADGE_LEADER_MAX + BADGE_R + outer }));
    // No badge on an arrowhead: the arrow's last HEAD_ZONE_PX, with the head's half-width.
    const onHead = (x: number, y: number) => this.heads.some((h) => {
      const p = nearestOnSegment(h, x, y);
      return Math.hypot(p.x - x, p.y - y) < outer + HEAD_HALF_PX + BADGE_GAP / 2;
    });
    // As boxes along each end, as the labels' marks are (drawFlight): a box around a slanted end would claim room beside
    // it. layoutBadges keeps BADGE_GAP from its obstacles, so these are the line itself plus a pixel; with the gap, a
    // badge keeps clear of the head's 3.3 px half-width.
    const half = HEAD_HALF_PX - BADGE_GAP + 1;
    const headBoxes = this.heads.flatMap((h) => {
      const len = Math.hypot(h.x1 - h.x0, h.y1 - h.y0);
      const out: Box[] = [];
      for (let k = HEAD_STEP_PX / 2; k < len; k += HEAD_STEP_PX) {
        const f = k / len;
        out.push({ x: h.x0 + (h.x1 - h.x0) * f - half, y: h.y0 + (h.y1 - h.y0) * f - half, w: 2 * half, h: 2 * half });
      }
      return out;
    });
    for (const [seq, n] of steps) {
      if (seq < 1 || seq > m.length) continue;
      const kind = d.kind(seq);
      // A send's badge on the start of its arrow; a delivery's or a drop's just before the arrow's end.
      const piece = ownArrow(seq, kind);
      if (piece !== undefined) {
        const apart = (b: { x: number; y: number }, x: number, y: number) => Math.hypot(b.x - x, b.y - y) < 2 * outer + BADGE_GAP;
        const clear = (x: number, y: number) =>
          !onArrows.some((b) => apart(b, x, y)) && !atEvents.some((b) => apart(b, x, y)) && !onHead(x, y) && !onLine(x, y) && ![...discs, ...fans].some((dc) => nearDisc(dc, x, y, outer)) && !diamonds.some((dm) => diamondDistance(dm, x, y) < outer + BADGE_GAP);
        const along = this.badgeOnPiece(piece, kind === EventKind.EvSend, clear, g);
        if (along !== null) {
          onArrows.push({ ...along, n });
          continue;
        }
      }
      const lane = this.laneOrClient(d.node(seq));
      if (lane === null) continue;
      const x = this.x(g, m.timeOf(seq));
      if (x < g.gutter - BADGE_R || x > g.right + BADGE_R) continue;
      const y = this.laneY(g, lane);
      points.push({ x, y, n });
      seqOf.set(n, seq);
    }
    const laid = layoutBadges(points, outer, [...headBoxes, ...vlines], g.gutter, g.right, diamonds, { minY: RULER, maxY: g.bottom, badges: onArrows, discs });
    const lines = this.pieces.length <= SEGMENT_BUDGET ? this.pieces : [];
    // A line that starts or ends at the badge's point meets it there; only a line passing through it misleads.
    const meets = (x: number, y: number, b: Box) => x >= b.x - 2 && x <= b.x + b.w + 2 && y >= b.y - 2 && y <= b.y + b.h + 2;
    const crossed = (b: Box, n: number) => {
      const seq = seqOf.get(n);
      const cx = b.x + b.w / 2;
      const cy = b.y + b.h / 2;
      if (onHead(cx, cy) || onLine(cx, cy) || discs.some((dc) => nearDisc(dc, cx, cy, outer))) return true;
      return lines.some((l) => l.send !== seq && l.end !== seq && !meets(l.x0, l.y0, b) && !meets(l.x1, l.y1, b) && segmentHitsBox(l, b));
    };
    // The badges on arrows stay where they are (an anchor of their own keeps moveOffLines off them); the others keep clear of them.
    const moved = moveOffLines([...laid, ...onArrows.map((b) => ({ ...b, ax: b.x, ay: b.y }))], outer, crossed, { x: g.gutter, y: RULER, w: g.right - g.gutter, h: g.bottom - RULER }, diamonds).slice(0, laid.length);
    return [...moved, ...onArrows].sort((a, b) => a.n - b.n);
  }

  /**
   * A point on a drawn part of an arrow for a step badge: BADGE_R * 2.5
   * from its sender's end (`fromStart`) or from its arrowhead, further along
   * when `clear` says that spot is taken, and inside the plot. Null when the
   * part is too short or out of view.
   */
  private badgeOnPiece(p: Piece, fromStart: boolean, clear: (x: number, y: number) => boolean, g: Geometry): { x: number; y: number } | null {
    const len = Math.hypot(p.x1 - p.x0, p.y1 - p.y0);
    for (const dist of [2.5, 4.5, 6.5, 1.5].map((k) => k * BADGE_R)) {
      if (dist > len - 2) continue;
      const f = fromStart ? dist / len : 1 - dist / len;
      const x = p.x0 + (p.x1 - p.x0) * f;
      const y = p.y0 + (p.y1 - p.y0) * f;
      if (x < g.gutter + BADGE_R || x > g.right - BADGE_R) continue;
      if (clear(x, y)) return { x, y };
    }
    return null;
  }

  /** Draws the step badges where layoutSteps put them. */
  /** The violation's diamond with its "!", at (x, y). */
  private violationGlyph(p: TimelinePalette, x: number, y: number): void {
    const ctx = this.ctx;
    ctx.globalAlpha = 1;
    diamond(ctx, x, y, VIOLATION_R, p.violation);
    ctx.fillStyle = p.bg;
    ctx.font = `700 11px ${p.font}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("!", x, y + 0.5);
    ctx.textAlign = "left";
  }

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
      ctx.strokeStyle = p.halo;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x, y, BADGE_R, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = p.onHighlight;
      ctx.font = `700 10px ${p.font}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(n), x, y + 0.5);
      ctx.textAlign = "left";
    }
    // The violation's diamond stays on top: no badge or leader ever covers it.
    for (const d of this.diamonds) this.violationGlyph(p, d.x, d.y);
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
    const at = g.rows.findIndex((row) => y < row.bottom);
    const lane = (at < 0 ? g.rows.length : at) - 1;
    const reach = 10;
    const lo = m.firstAtOrAfter(this.timeAtX(g, x - reach));
    const hi = m.lastAtOrBefore(this.timeAtX(g, x + reach));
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

/** A tick of the ruler; `exact` marks the time of a stretch's first event, where no round value has room (ticks). */
interface RulerTick extends Tick {
  readonly exact: boolean;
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

/** What a node-down or partition band is called on the plot (BandView). */
interface BandText {
  readonly label: string;
  readonly name: string;
  readonly tip: string;
}

/** A partition's name and tooltip. */
function partitionText(m: TimelineModel, b: Band): BandText {
  const when = (seq: number) => formatAxisPoint(m.timeOf(seq), m.endNs);
  const oneWay = (b.flags & FlagAsymmetric) !== 0;
  const name = oneWay ? "one-way partition" : "partition";
  const tip = `A ${name} between ${nodeName(b.node)} and ${nodeName(b.peer)} from ${when(b.start)} to ${when(b.end)}: messages ${oneWay ? "one way" : "either way"} between them are lost.`;
  return { label: name, name, tip };
}

/** A node-down band's name, with how long the whole outage lasts, and its tooltip; a break that cuts part of it says how much of the axis it skips (placeBreakNotes). */
function crashText(m: TimelineModel, b: Band): BandText {
  const when = (seq: number) => formatAxisPoint(m.timeOf(seq), m.endNs);
  const length = b.end > m.length ? null : formatAxisSpan(m.timeOf(b.end) - m.timeOf(b.start), m.endNs);
  const name = `${nodeName(b.node)} down`;
  const tip = `${nodeName(b.node)} is down from ${when(b.start)} ${length === null ? "to the end of the run" : `to ${when(b.end)}, ${length} in all`}.`;
  return { label: length === null ? name : `${name} for ${length}`, name, tip };
}

/** An off-screen canvas for a scene layer, or null outside a browser. */
export function offscreenLayer(): CanvasRenderingContext2D | null {
  if (typeof document === "undefined") return null;
  return document.createElement("canvas").getContext("2d");
}

/** Two 32-bit FNV-1a hashes with different seeds over a run of numbers, for a key built without strings. */
class Hash2 {
  a = 0;
  b = 0;

  reset(): void {
    this.a = 0x811c9dc5;
    this.b = 0x01000193;
  }

  add(n: number): this {
    const x = n | 0;
    this.a = Math.imul(this.a ^ x, 0x01000193) >>> 0;
    this.b = Math.imul(this.b ^ x, 0x5bd1e995) >>> 0;
    return this;
  }

  /** A coordinate to a tenth of a pixel. */
  tenth(x: number): this {
    return this.add(Math.round(x * 10));
  }

  text(t: string): this {
    for (let i = 0; i < t.length; i++) this.add(t.charCodeAt(i));
    return this.add(t.length);
  }
}

const NO_STATS: RenderStats = { from: 0, to: 0, events: 0, flights: 0, labels: 0, unlabelled: 0, before: 0, after: 0 };

/** A message's line, filled in place (flightGeometryInto). */
type MutableFlightGeo = { -readonly [K in keyof Omit<FlightGeo, "i">]: Omit<FlightGeo, "i">[K] };

/**
 * What the scene on the layer was drawn for: every part of a view but the
 * messages in flight and the fractional playhead they move with. The caller
 * may fill one view object again for each frame, so the parts are copied,
 * not the object kept.
 */
class SceneKey {
  private drawn = false;
  private position = 0;
  private playheadNs = 0;
  private t0 = 0;
  private nsPerPx = 0;
  private warp: TimeWarp | undefined;
  private lanes: readonly Lane[] = [];
  private selectedTxn: bigint | null = null;
  private paymentEvents: readonly number[] | null = null;
  private first: number | undefined;
  private last: number | undefined;
  private allTraffic = false;
  private focus: number | null = null;
  private chain: ReadonlySet<number> | null = null;
  private steps: ReadonlyMap<number, number> | null = null;
  private narrated: number | null | undefined;
  private inFlight = false;
  private traffic: TrafficText | null = null;
  private palette: TimelinePalette | null = null;

  clear(): void {
    this.drawn = false;
  }

  take(v: TimelineViewState): void {
    this.drawn = true;
    this.position = v.position;
    this.playheadNs = v.playheadNs;
    this.t0 = v.t0;
    this.nsPerPx = v.nsPerPx;
    this.warp = v.warp;
    this.lanes = v.lanes;
    this.selectedTxn = v.selectedTxn;
    this.paymentEvents = v.paymentEvents;
    this.first = v.window?.first;
    this.last = v.window?.last;
    this.allTraffic = v.allTraffic;
    this.focus = v.focus;
    this.chain = v.chain;
    this.steps = v.steps;
    this.narrated = v.narrated;
    this.inFlight = v.inFlight;
    this.traffic = v.traffic;
    this.palette = v.palette;
  }

  matches(v: TimelineViewState): boolean {
    return (
      this.drawn &&
      this.position === v.position &&
      this.playheadNs === v.playheadNs &&
      this.t0 === v.t0 &&
      this.nsPerPx === v.nsPerPx &&
      this.warp === v.warp &&
      this.lanes === v.lanes &&
      this.selectedTxn === v.selectedTxn &&
      this.paymentEvents === v.paymentEvents &&
      this.first === v.window?.first &&
      this.last === v.window?.last &&
      this.allTraffic === v.allTraffic &&
      this.focus === v.focus &&
      this.chain === v.chain &&
      this.steps === v.steps &&
      this.narrated === v.narrated &&
      this.inFlight === v.inFlight &&
      this.traffic === v.traffic &&
      this.palette === v.palette
    );
  }
}

/** Where along its line a lost message's cross sits: inside its destination's lane, before the lane's line. */
function lostStop(geo: { readonly a: number; readonly b: number }): number {
  return 1 - 0.4 / Math.max(1, Math.abs(geo.b - geo.a));
}

/** The part of a step badge other labels keep clear of. */
function badgeBox(b: Badge): Box {
  // With its halo, so no label or note touches it.
  const r = BADGE_R + 1;
  return { x: b.x - r, y: b.y - r, w: 2 * r, h: 2 * r };
}

/** An arrow's label in its short forms, longest first, each once: the short form, the name and its fault, the name. */
function shorter(a: ArrowLabel): string[] {
  return [...new Set([a.short, a.faulted, a.bare])];
}

/**
 * How a message that crosses an axis break was in flight: "delayed 1.02 s", "reordered after 1.02 s", "lost after
 * 0.300 s", "arrives after 0.520 s".
 */
function flightNote(status: FlightStatus, reordered: boolean, ns: number, maxNs: number): string {
  // In the ruler's unit, to three digits, so a delay reads against the times on the ruler.
  const span = formatAxisSpan(ns, maxNs);
  if (reordered) return `reordered after ${span}`;
  if (status === FlightStatus.Delayed) return `delayed ${span}`;
  if (status === FlightStatus.Dropped) return `lost after ${span}`;
  return `arrives after ${span}`;
}

/**
 * Arrows with the same label whose middles lie within REPEAT_GAP_PX of each
 * other share one label with a count ("×3"), kept on the member nearest the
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
      if (keep !== null) out.push(run.length === 1 ? keep : { ...keep, full: `${keep.full} ×${String(run.length)}`, short: `${keep.short} ×${String(run.length)}`, faulted: `${keep.faulted} ×${String(run.length)}`, bare: `${keep.bare} ×${String(run.length)}` });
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

/**
 * The state change a narrated story step makes: its own event when it is one, else the payment's next event when
 * that is a state change at the same node (a delivery and the state it moves its receiver to). Null without one.
 */
export function narratedChip(d: TimelineModel["decoder"], events: readonly number[], step: number): number | null {
  if (d.kind(step) === EventKind.EvTransition) return step;
  const next = events[events.indexOf(step) + 1];
  if (!events.includes(step) || next === undefined) return null;
  return d.kind(next) === EventKind.EvTransition && d.node(next) === d.node(step) ? next : null;
}

/** The note for labels left out for want of room: "3 labels hidden, zoom in". */
export function hiddenNote(n: number): string {
  return `${String(n)} ${n === 1 ? "label" : "labels"} hidden, zoom in`;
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

/**
 * Labels left out, grouped for their hidden-labels notes: by x, a group
 * ending where the next label is more than SUMMARY_GAP_PX away, and groups
 * whose notes would sit side by side merged into one.
 */
function summaryClusters(missed: readonly Missed[]): { x: number; n: number; names: string[] }[] {
  const out: { x: number; n: number; names: string[]; sum: number; last: number }[] = [];
  for (const m of [...missed].sort((a, b) => a.x - b.x)) {
    const c = out.at(-1);
    if (c !== undefined && m.x - c.last <= SUMMARY_GAP_PX) {
      c.n++;
      c.sum += m.x;
      c.last = m.x;
      c.names.push(m.name);
    } else out.push({ x: m.x, n: 1, names: [m.name], sum: m.x, last: m.x });
  }
  const merged: typeof out = [];
  for (const c of out) {
    const prev = merged.at(-1);
    if (prev !== undefined && c.sum / c.n - prev.sum / prev.n < SUMMARY_MERGE_PX) {
      prev.n += c.n;
      prev.sum += c.sum;
      prev.last = c.last;
      prev.names.push(...c.names);
    } else merged.push(c);
  }
  return merged.map((c) => ({ x: c.sum / c.n, n: c.n, names: c.names }));
}
