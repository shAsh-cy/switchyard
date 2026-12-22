import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { EventKind, NodeID } from "../../gen/constants.ts";
import { STORIES, storyUrl, type StoryInfo } from "../../fixtures/catalog.ts";
import { msgName, timerName } from "../model/describe.ts";
import { narratedAt } from "../narration/position.ts";
import { nodeName } from "../model/ids.ts";
import { explainViolation } from "../model/explain.ts";
import { freezeSteps } from "../narration/steps.ts";
import { CheckpointIndex } from "../state/checkpoints.ts";
import { PaymentModels } from "../payment/models.ts";
import { RunTraffic } from "../payment/traffic.ts";
import { TraceIndex } from "../state/traceIndex.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import { SHORT_PAYMENT, chainFit, isQuiet, onLanes, paymentFit, wholeFit, type ViewFit } from "./fit.ts";
import { formatAxisPoint, formatAxisSpan } from "./axis.ts";
import { overlaps, type Box } from "../geometry.ts";
import { boxToSegment, diamondDistance, entersBand, nearestOnBox, segmentHitsBox, segmentsCross } from "./labels.ts";
import { FlightStatus, TimelineModel, type Lane } from "./model.ts";
import { CanvasTimelineRenderer, NEAR_REACH_PX, gutterFor, hiddenNote, narratedChip, noteHeightFor, THIN_ROW_PX, plotWidthFor, type RenderStats, type TimelinePalette, type TimelineViewState } from "./renderer.ts";
import { FOLLOW_MARGIN, TimelineViewport } from "./viewport.ts";
import { CANVAS_SIZES } from "./canvasSizes.ts";

// The bundled stories, in every view a reader can reach: opened by a link
// or a narrated step at each event of the payment, and played from the
// opening, with only the payment drawn and with all traffic, at every canvas
// size the recorder measures (1366 and 1440 px screens, on a first visit,
// when the stories' introduction pushes the timeline down, and after it;
// a 390 px phone), and in the freeze-frame. Checking only the
// opening and playback from it, or sizes the page does not lay out, would
// miss the states a reader reaches. The layout rules
// (docs/adr/0020) hold in every frame:
//
//  1. No label overlaps another label, a state chip, a step badge, or a glyph
//     (an event, an arrowhead, a cross, a clock), and none lies on an arrow
//     other than its own (for a chip or a timer's label: an arrow that does
//     not start or end at its event).
//  2. A leader line is at most 24 px long and crosses no other arrow; an
//     arrow's label lies within 24 px of the part of its arrow near the sender.
//  3. Along a lane, state chips read left to right in the order of their
//     events in time.
//  4. No event of the payment but a timer (a timer firing, or a stale one
//     ignored), no playhead, and no edge of a node-down or partition period
//     lies inside an axis break, nor a period with no event of the payment in
//     it: a break holds idle time and timers only (and the idle middle of a
//     long outage, its band drawn through the break), and its note counts the
//     timers.
//  5. At 1366 px every arrow of a payment of at most 40 events is labelled,
//     and in a freeze-frame every arrow of the causal chain at both sizes.
//  6. A message that crosses a break is one arrow from its send to its
//     delivery, with its label when rule 5 asks for one (in a freeze-frame,
//     the payment's other messages are faint context, unlabelled).
//  7. The ruler keeps at least three labelled ticks, none repeated.
//  8. Step badges keep 2 px clear of each other and of the violation's
//     diamond (measured from its outline), which is drawn over them; a badge
//     set apart from its event has a leader at most 16 px long. As drawn, a
//     badge keeps 4 px from the focus ring around the
//     violation, from the playhead's and the violation's lines, and from every
//     clock but its own event's; the e2e tests check the same in the browser.
//  9. The playhead's line, its time label, and the dots of the messages in
//     flight read one time through one axis: the line is at the x of the time
//     its label reads, the current event's own, and each dot lies on its
//     arrow at that x (a lost message's stops at its cross).
// 10. An arrow's visible ends lie on its own lanes: one that leaves or enters
//     the window ends at the edge on the lane of its other end, never on a
//     lane it passes.
// 11. Labels are drawn last, on a pill as wide as their text: no glyph, no
//     message in flight, and no other arrow lies under a label.
// 12. An arrow's label lies within 24 px of the first NEAR_REACH_PX of its
//     arrow, from its sender or where it comes into view.
// 13. With only the payment drawn, on a desktop, every arrow in view is
//     labelled for the short payments and the recovered Credit; at most three
//     go to hidden-labels notes for the lost Credit and the caught bug, and
//     each note names what it leaves out. On a phone a busy payment
//     opens on a window around the playhead, and the plot keeps 270 px beside lane names
//     with their roles.

/**
 * The advance of one character of the timeline's monospace face at a font size, as Chromium draws it in the
 * screenshots: 0.6 em, rounded to whole pixels (6 px at 10 px, 7 px at 11 px). One advance of 6.6 px for
 * every size would measure labels at 11 px narrower than they are drawn.
 */
function advance(size: number): number {
  return Math.round(size * 0.6);
}

/** A point of a drawn path. */
interface Pt {
  readonly x: number;
  readonly y: number;
}

/** A path the renderer filled or stroked, as it reached the canvas. */
interface DrawnShape {
  readonly op: "fill" | "stroke";
  readonly style: string;
  readonly width: number;
  readonly alpha: number;
  /** Its straight runs: each subpath's points in order (a closed subpath repeats its first point). */
  readonly runs: readonly (readonly Pt[])[];
  readonly arcs: readonly { readonly x: number; readonly y: number; readonly r: number }[];
  /** Drawn by roundRect (a label's pill). */
  readonly rounded: boolean;
  /** The clip in force: what lies outside it is not on the canvas. */
  readonly clip: Box | null;
}

/**
 * What one frame put on the canvas: every path filled or stroked and every rectangle, in canvas pixels (the tests
 * draw at a device pixel ratio of 1). The rules read these, not only the renderer's record of what it meant to
 * draw: a defect on the canvas can pass every test over that record.
 */
class DrawLog {
  shapes: DrawnShape[] = [];
  /** The text filled, where, in which font and alignment, and inside which clip. */
  texts: { text: string; x: number; y: number; font: string; align: string; baseline: string; clip: Box | null }[] = [];
  reset(): void {
    this.shapes = [];
    this.texts = [];
  }
}

/** The bounding box of points. */
function boundsOf(pts: readonly Pt[]): Box {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of pts) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * A 2D context that records the paths and rectangles drawn (DrawLog); text is measured at the advance of its font's
 * size. Path calls are kept as points, arcs as circles; arcTo marks a rounded rectangle.
 */
function recordingContext(log: DrawLog): CanvasRenderingContext2D {
  const props: Record<string, unknown> = { globalAlpha: 1, lineWidth: 1, fillStyle: "#000", strokeStyle: "#000", font: "10px monospace" };
  let runs: Pt[][] = [];
  let arcs: { x: number; y: number; r: number }[] = [];
  let rounded = false;
  let clip: Box | null = null;
  const clips: (Box | null)[] = [];
  const push = (p: Pt) => {
    const r = runs.at(-1);
    if (r === undefined) runs.push([p]);
    else r.push(p);
  };
  const record = (op: "fill" | "stroke", shapeRuns: Pt[][], shapeArcs: typeof arcs, round: boolean) => {
    log.shapes.push({ op, style: String(op === "fill" ? props.fillStyle : props.strokeStyle), width: Number(props.lineWidth), alpha: Number(props.globalAlpha), runs: shapeRuns, arcs: shapeArcs, rounded: round, clip });
  };
  const rectRun = (x: number, y: number, w: number, h: number): Pt[] => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }, { x, y }];
  const methods: Record<string, (...a: number[]) => void> = {
    beginPath: () => {
      runs = [];
      arcs = [];
      rounded = false;
    },
    moveTo: (x, y) => runs.push([{ x, y }]),
    lineTo: (x, y) => {
      push({ x, y });
    },
    arcTo: (x1, y1) => {
      rounded = true;
      push({ x: x1, y: y1 });
    },
    closePath: () => {
      const r = runs.at(-1);
      const p0 = r?.[0];
      if (r !== undefined && p0 !== undefined) r.push(p0);
    },
    arc: (x, y, r) => arcs.push({ x, y, r }),
    rect: (x, y, w, h) => runs.push(rectRun(x, y, w, h)),
    fill: () => {
      record("fill", runs.map((r) => [...r]), [...arcs], rounded);
    },
    stroke: () => {
      record("stroke", runs.map((r) => [...r]), [...arcs], rounded);
    },
    fillRect: (x, y, w, h) => {
      record("fill", [rectRun(x, y, w, h)], [], false);
    },
    strokeRect: (x, y, w, h) => {
      record("stroke", [rectRun(x, y, w, h)], [], false);
    },
    clip: () => {
      clip = boundsOf(runs.flat());
    },
    save: () => clips.push(clip),
    restore: () => {
      clip = clips.pop() ?? null;
    },
  };
  return new Proxy(props, {
    get(target, key) {
      if (typeof key !== "string") return undefined;
      if (key === "canvas") return undefined;
      if (key === "fillText") {
        return (text: string, x: number, y: number) =>
          log.texts.push({ text, x, y, font: String(target.font), align: typeof target.textAlign === "string" ? target.textAlign : "start", baseline: typeof target.textBaseline === "string" ? target.textBaseline : "alphabetic", clip });
      }
      if (key === "measureText") {
        return (text: string) => {
          const font = typeof target.font === "string" ? target.font : "";
          const size = Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 11);
          return { width: text.length * advance(size) };
        };
      }
      const m = methods[key];
      if (m !== undefined) return m;
      if (key in target) return target[key];
      return () => undefined;
    },
    set(target, key, value) {
      if (typeof key === "string") target[key] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

/** What each renderer drew in its last frame. */
const drawLogs = new WeakMap<CanvasTimelineRenderer, DrawLog>();

function drawnBy(r: CanvasTimelineRenderer): DrawLog {
  const log = drawLogs.get(r);
  if (log === undefined) throw new Error("a renderer without a draw log");
  return log;
}

/** The step badges on the canvas: discs of the badge's radius in the highlight colour, with the halo's stroke. */
function drawnBadges(log: DrawLog): { x: number; y: number; r: number }[] {
  const out: { x: number; y: number; r: number }[] = [];
  for (const s of log.shapes) {
    if (s.op !== "stroke" || s.style !== palette.halo) continue;
    for (const a of s.arcs) if (a.r === BADGE_R) out.push({ x: a.x, y: a.y, r: a.r + s.width / 2 });
  }
  return out;
}

/** An arrowhead's size, as the renderer draws it: two strokes of 8 px meeting at the tip. */
const HEAD_PX = 8;
/** The end of an arrow other labels, chips and badges keep off: its last 12 px. */
const HEAD_ZONE_PX = 12;

/**
 * The arrowheads on the canvas, inside the clip in force when they were drawn: each as the last HEAD_ZONE_PX of its
 * arrow, from its tip back along the arrow, with the head's half-width.
 */
function drawnHeads(log: DrawLog): { tip: Pt; back: Pt; half: number }[] {
  const out: { tip: Pt; back: Pt; half: number }[] = [];
  for (const s of log.shapes) {
    if (s.arcs.length > 0 || s.rounded || s.alpha < 0.5) continue;
    for (const r of s.runs) {
      const [a, tip, b] = r;
      if (a === undefined || tip === undefined || b === undefined || r.length < 3 || r.length > 4) continue;
      if (Math.abs(Math.hypot(a.x - tip.x, a.y - tip.y) - HEAD_PX) > 0.01 || Math.abs(Math.hypot(b.x - tip.x, b.y - tip.y) - HEAD_PX) > 0.01) continue;
      if (s.clip !== null && (tip.x < s.clip.x || tip.x > s.clip.x + s.clip.w || tip.y < s.clip.y || tip.y > s.clip.y + s.clip.h)) continue;
      const mx = (a.x + b.x) / 2 - tip.x;
      const my = (a.y + b.y) / 2 - tip.y;
      const k = HEAD_ZONE_PX / Math.max(0.001, Math.hypot(mx, my));
      out.push({ tip, back: { x: tip.x + mx * k, y: tip.y + my * k }, half: Math.hypot(a.x - b.x, a.y - b.y) / 2 });
    }
  }
  return out;
}

/** The pills of labels and chips on the canvas: rounded rectangles filled with the background. */
function drawnPills(log: DrawLog): Box[] {
  return log.shapes.filter((s) => s.rounded && s.op === "fill" && s.style === palette.bg).map((s) => boundsOf(s.runs.flat()));
}

/**
 * The events' glyphs on the canvas, inside the clip: a state change's square (8 px), a send's dot (3 px), an ignored
 * message's box (7 px), a posting's disc and a timer's clock (5 px radius).
 */
function drawnDots(log: DrawLog): Box[] {
  const out: Box[] = [];
  const inClip = (b: Box, c: Box | null) => c === null || overlaps(b, c);
  for (const s of log.shapes) {
    if (s.rounded || s.alpha < 0.5) continue;
    for (const a of s.arcs) {
      const b = { x: a.x - a.r, y: a.y - a.r, w: 2 * a.r, h: 2 * a.r };
      if (a.r === 5 && inClip(b, s.clip)) out.push(b);
    }
    if (s.arcs.length > 0 || s.runs.length !== 1) continue;
    const [run] = s.runs;
    if (run?.length !== 5) continue;
    const b = boundsOf(run);
    if (b.w === b.h && [3, 7, 8].includes(b.w) && inClip(b, s.clip)) out.push(b);
  }
  return out;
}

/** Whether a box comes within `pad` of the segment from p to q. */
function nearSegment(b: Box, p: Pt, q: Pt, pad: number): boolean {
  return segmentHitsBox({ x0: p.x, y0: p.y, x1: q.x, y1: q.y }, { x: b.x - pad, y: b.y - pad, w: b.w + 2 * pad, h: b.h + 2 * pad });
}

/** The distance from a point to the segment from p to q. */
function toSegment(c: Pt, p: Pt, q: Pt): number {
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  const len2 = dx * dx + dy * dy;
  const k = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((c.x - p.x) * dx + (c.y - p.y) * dy) / len2));
  return Math.hypot(c.x - (p.x + dx * k), c.y - (p.y + dy * k));
}

/**
 * Between two step badges as drawn, halo to halo (rule 8): at 2 px, two badges with a chain
 * arrow between them read as one shape.
 */
const BADGE_CLEAR_PX = 4;

/** The clocks on the canvas (a timer's, a delayed message's): stroked circles of 5 px, with their stroke's half-width. */
function drawnClocks(log: DrawLog): { x: number; y: number; r: number }[] {
  return log.shapes.filter((s) => s.op === "stroke" && s.alpha >= 0.5).flatMap((s) => s.arcs.filter((a) => a.r === 5).map((a) => ({ x: a.x, y: a.y, r: a.r + s.width / 2 })));
}

/** The violation's diamonds on the canvas, with the ring of the focused event around one where it is drawn. */
function drawnViolations(log: DrawLog): { x: number; y: number; ring: number }[] {
  const rings = log.shapes.filter((s) => s.op === "stroke" && s.style === palette.highlight).flatMap((s) => s.arcs.filter((a) => a.r === 9).map((a) => ({ ...a, outer: a.r + s.width / 2 })));
  return log.shapes
    .filter((s) => s.op === "fill" && s.style === palette.violation && s.arcs.length === 0 && s.runs.length === 1 && s.runs[0]?.length === 5)
    .map((s) => boundsOf(s.runs.flat()))
    .map((b) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 }))
    .map((c) => ({ ...c, ring: rings.find((r) => Math.hypot(r.x - c.x, r.y - c.y) < 0.5)?.outer ?? 0 }));
}

/** The vertical lines the full height of the lanes: the playhead's and the violation's, with their half-widths. */
function drawnPlayheadLines(log: DrawLog): { x: number; half: number }[] {
  return log.shapes
    .filter((s) => s.op === "stroke" && (s.style === palette.playhead || s.style === palette.violation))
    .flatMap((s) => s.runs.filter((r) => r.length === 2 && r[0]?.x === r[1]?.x && r[0]?.y === RULER).map((r) => ({ x: r[0]?.x ?? 0, half: s.width / 2 })));
}

/**
 * Rules read from the canvas: step badges as drawn keep BADGE_CLEAR_PX apart and off
 * every arrowhead (the last HEAD_ZONE_PX of an arrow); no label's or chip's pill lies on an arrowhead. And a
 * badge keeps BADGE_CLEAR_PX from the playhead's line and the violation's, from the violation's
 * diamond and the focus ring around it, and from every clock but the one of its own event, which it sits on.
 */
function expectDrawnClear(log: DrawLog, where: string): void {
  const badges = drawnBadges(log);
  const heads = drawnHeads(log);
  const clocks = drawnClocks(log);
  const violations = drawnViolations(log);
  const lines = drawnPlayheadLines(log);
  badges.forEach((p, i) => {
    const at = `badge drawn at ${p.x.toFixed(0)},${p.y.toFixed(0)}`;
    for (const q of badges.slice(i + 1)) {
      const gap = Math.hypot(p.x - q.x, p.y - q.y) - p.r - q.r;
      if (gap < BADGE_CLEAR_PX - 0.01) expect.fail(`badges drawn at ${p.x.toFixed(0)},${p.y.toFixed(0)} and ${q.x.toFixed(0)},${q.y.toFixed(0)} ${gap.toFixed(1)} px apart ${where}`);
    }
    for (const h of heads) {
      if (toSegment(p, h.tip, h.back) < p.r + h.half) expect.fail(`${at} on the arrowhead at ${h.tip.x.toFixed(0)},${h.tip.y.toFixed(0)} ${where}`);
    }
    for (const l of lines) if (Math.abs(p.x - l.x) < p.r + l.half + BADGE_CLEAR_PX - 0.01) expect.fail(`${at} on the playhead's or the violation's line at ${l.x.toFixed(1)} ${where}`);
    for (const d of violations) {
      const gap = Math.min(diamondDistance({ x: d.x, y: d.y, r: 9 }, p.x, p.y), Math.hypot(p.x - d.x, p.y - d.y) - d.ring) - p.r;
      if (gap < BADGE_CLEAR_PX - 0.01) expect.fail(`${at} ${gap.toFixed(1)} px from the violation at ${d.x.toFixed(0)},${d.y.toFixed(0)} ${where}`);
    }
    for (const c of clocks) {
      const dist = Math.hypot(p.x - c.x, p.y - c.y);
      if (dist > 0.5 && dist - p.r - c.r < BADGE_CLEAR_PX - 0.01) expect.fail(`${at} ${(dist - p.r - c.r).toFixed(1)} px from the clock at ${c.x.toFixed(0)},${c.y.toFixed(0)} ${where}`);
    }
  });
  const dots = drawnDots(log);
  for (const b of drawnPills(log)) {
    for (const d of dots) if (overlaps(b, d)) expect.fail(`a label drawn at ${b.x.toFixed(0)},${b.y.toFixed(0)} (${b.w.toFixed(0)} wide) on an event's dot at ${(d.x + d.w / 2).toFixed(0)},${(d.y + d.h / 2).toFixed(0)} ${where}`);
    for (const h of heads) {
      if (nearSegment(b, h.tip, h.back, h.half - 0.5)) expect.fail(`a label drawn at ${b.x.toFixed(0)},${b.y.toFixed(0)} (${b.w.toFixed(0)} wide) on the arrowhead at ${h.tip.x.toFixed(0)},${h.tip.y.toFixed(0)} ${where}`);
    }
  }
}

/**
 * The box of each text on the canvas, as filled: its advance for its font's size wide (as measureText gives it) and its
 * font's size high, placed by its alignment and baseline, and cut to the clip in force. Text wholly outside its clip is
 * not on the canvas and has no box. The same text drawn again at the same place (the violation's mark, drawn again over
 * the step badges) is one text.
 */
function drawnTextBoxes(log: DrawLog): { text: string; box: Box }[] {
  const out: { text: string; box: Box }[] = [];
  const seen = new Set<string>();
  for (const t of log.texts) {
    const key = `${t.text}@${String(t.x)},${String(t.y)},${t.font}`;
    if (t.text.trim() === "" || seen.has(key)) continue;
    seen.add(key);
    const size = Number(/(\d+(?:\.\d+)?)px/.exec(t.font)?.[1] ?? 11);
    const w = t.text.length * advance(size);
    const x = t.align === "center" ? t.x - w / 2 : t.align === "right" || t.align === "end" ? t.x - w : t.x;
    const y = t.baseline === "middle" ? t.y - size / 2 : t.baseline === "top" ? t.y : t.baseline === "bottom" ? t.y - size : t.y - size * 0.8;
    let box: Box = { x, y, w, h: size };
    const c = t.clip;
    if (c !== null) {
      const x0 = Math.max(box.x, c.x);
      const y0 = Math.max(box.y, c.y);
      const x1 = Math.min(box.x + box.w, c.x + c.w);
      const y1 = Math.min(box.y + box.h, c.y + c.h);
      if (x1 <= x0 || y1 <= y0) continue;
      box = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    }
    out.push({ text: t.text, box });
  }
  return out;
}

/** No text on the canvas overlaps other text: labels, chips, notes, the ruler's and the lanes' names, the playhead's time. */
function expectNoTextOverlap(log: DrawLog, where: string): void {
  const boxes = drawnTextBoxes(log);
  boxes.forEach((a, i) => {
    for (const b of boxes.slice(i + 1)) {
      if (overlaps(a.box, b.box)) {
        expect.fail(`"${a.text}" at ${a.box.x.toFixed(0)},${a.box.y.toFixed(0)} overlaps "${b.text}" at ${b.box.x.toFixed(0)},${b.box.y.toFixed(0)} ${where}`);
      }
    }
  });
}

const palette: TimelinePalette = {
  bg: "#000", laneBg: "#111", laneBgAlt: "#121", grid: "#222", text: "#fff", textDim: "#aaa",
  lanes: ["#a00", "#0a0", "#00a", "#aa0"], delivered: "#fff", dropped: "#f00", duplicate: "#fa0",
  delayed: "#0af", violation: "#f0f", highlight: "#ff0", halo: "#010101", onHighlight: "#000", playhead: "#fff", partition: "#333", crash: "#311",
  plate: "#141414", track: "#2a2a2a",
  aspects: { clear: "#0f0", caution: "#fb0", danger: "#f44", reversed: "#48f", dark: "#555" },
  font: "monospace",
};

/**
 * Canvas sizes of the timeline, as the recorder lays it out (canvasSizes.ts; the e2e captures check every canvas
 * they show is one of these): at 1366x768 and 1440x900 after the first visit, and on a first visit, when the
 * stories' introduction pushes the timeline down; and at 390x844. The 1440 px heights do not
 * follow the open legend's, which differs by story and mode: if they did, the freeze-frame and story 2 would be
 * drawn at heights no test draws (964x378, 964x366, 964x346), and their defects would pass the rules here.
 */
const SIZES = CANVAS_SIZES;
// A sweep test draws every view a reader reaches in one story at one size (hundreds of renders, each checked
// against every layout rule), so it is large by design. Alone it takes 0.2 to 1.8 s with or without coverage
// (load about 2); as the first sweep of its file in the full coverage run, beside the other test workers on
// 6 cores, one took 11 s. The limit covers that; what the sweep checks is unchanged.
const SWEEP_TIMEOUT_MS = 30_000;
type Size = (typeof SIZES)[number];
/**
 * A 1366 px canvas 300 px high, taller than the 270 px the page gives it. Tests written against it keep it, so
 * none of them is loosened by the smaller size; the measured size is in SIZES.
 */
const TALL_1366: Size = { name: "1366", width: 890, height: 300 } as unknown as Size;
/** The note for labels left out for want of room, whole or short. */
const HIDDEN = /^\d+ (labels? hidden, zoom in|hidden)$/;
/** Canvases narrower than this are a phone's. */

const NARROW_CANVAS = 400;
/** How many arrows in a view may go to hidden-labels notes on a desktop, with only the payment drawn. */
const UNLABELLED_LIMIT: Readonly<Record<string, number>> = { clean: 0, timeout: 3, "already-credited": 0, recovery: 0, bug: 3 };
const RULER = 32;
const RIGHT_PAD = 12;
/** The longest leader line, and the farthest a label sits from its arrow. */
const LEADER_MAX = 24;
const BADGE_R = 8;

function load(s: StoryInfo) {
  const b = readFileSync(fileURLToPath(storyUrl(s)));
  const d = new BinaryTraceDecoder(new Uint8Array(b).buffer);
  const index = new TraceIndex(d);
  const model = new TimelineModel(d);
  // The names drawn and the story's steps, from the payment's shared model as the recorder reads them.
  const payment = new PaymentModels({ decoder: d, index, model, checkpoints: new CheckpointIndex(d) }).of(s.focusTxn);
  const captions = payment?.captions ?? [];
  const steps = captions.map((c) => c.seq);
  const traffic = new RunTraffic(model, payment);
  return { d, index, model, txn: s.focusTxn, events: index.eventsOf(s.focusTxn), lanes: model.lanesFor(s.focusTxn), steps, captions, traffic };
}

type Loaded = ReturnType<typeof load>;

/** A viewport over a fitted view, as the recorder's Timeline builds it. */
interface View {
  readonly vp: TimelineViewport;
  readonly fit: ViewFit;
  /** The view's axis position of a virtual time. */
  readonly u: (t: number) => number;
}

/** One renderer per trace and canvas size, as the recorder keeps one for its canvas across frames. */
const renderers = new WeakMap<TimelineModel, Map<string, CanvasTimelineRenderer>>();

function rendererFor(l: Loaded, size: Size): CanvasTimelineRenderer {
  let bySize = renderers.get(l.model);
  if (bySize === undefined) renderers.set(l.model, (bySize = new Map<string, CanvasTimelineRenderer>()));
  const key = `${String(size.width)}x${String(size.height)}`;
  let r = bySize.get(key);
  if (r === undefined) {
    const log = new DrawLog();
    r = new CanvasTimelineRenderer(recordingContext(log), null);
    drawLogs.set(r, log);
    r.setModel(l.model);
    r.resize(size.width, size.height, 1);
    bySize.set(key, r);
  }
  return r;
}

function draw(l: Loaded, s: StoryInfo, size: Size, view: View, over: Partial<TimelineViewState> = {}) {
  const r = rendererFor(l, size);
  const position = l.events[0] ?? 0;
  const v: TimelineViewState = {
    position,
    playheadNs: l.model.timeOf(position),
    t0: view.vp.t0,
    nsPerPx: view.vp.nsPerPx,
    warp: view.fit.warp,
    lanes: l.lanes,
    selectedTxn: s.focusTxn,
    paymentEvents: l.events,
    window: view.fit.window ?? null,
    allTraffic: false,
    focus: null,
    chain: null,
    steps: null,
    inFlight: true,
    traffic: l.traffic,
    palette,
    ...over,
  };
  drawnBy(r).reset();
  const stats = r.render(v);
  return { r, stats, v };
}

function view(l: Loaded, width: number, fit: ViewFit | null): View {
  if (fit === null) throw new Error("no fit");
  const vp = new TimelineViewport(fit.warp.u(l.model.startNs), fit.warp.u(l.model.endNs));
  vp.setWidth(plotWidthFor(width));
  vp.fit(fit.from, fit.to);
  return { vp, fit, u: (t) => fit.warp.u(t) };
}

/** The view the recorder opens a payment on, with the playhead on event `at` (0 before the first event), and its lanes. */
function opening(l: Loaded, size: Size, at = 0, lanes: readonly Lane[] = l.lanes): View {
  const ns = at > 0 ? l.model.timeAt(at) : undefined;
  const v = view(l, size.width, paymentFit(onLanes(l.model, lanes, l.txn, l.traffic), l.events, plotWidthFor(size.width), ns));
  // As the Timeline follows the playhead: within the payment, or the window of it.
  if (ns !== undefined) {
    keepNarrated(l, v, at);
    v.vp.ensureVisible(v.u(Math.max(firstOf(l, v), Math.min(lastOf(l, v), ns))), FOLLOW_MARGIN);
  }
  return v;
}

/** As the Timeline follows the playhead: the narrated step's event in view first, when it is in the window. */
function keepNarrated(l: Loaded, v: View, position: number): void {
  const q = narratedAt(l.steps, position);
  const first = v.fit.window?.first ?? l.events[0] ?? 1;
  const last = v.fit.window?.last ?? l.events.at(-1) ?? 1;
  if (q !== null && q >= first && q <= last) v.vp.ensureVisible(v.u(l.model.timeOf(q)), FOLLOW_MARGIN);
}

/** The time of the first and the last event of the payment the view is fitted to (its window, or all of it). */
function firstOf(l: Loaded, v: View): number {
  return l.model.timeOf(v.fit.window?.first ?? l.events[0] ?? 1);
}
function lastOf(l: Loaded, v: View): number {
  return l.model.timeOf(v.fit.window?.last ?? l.events.at(-1) ?? 1);
}

/**
 * The lanes a message touches, in the order of the lanes drawn (with all traffic, the payment's and then the other
 * banks'); the client's lane is -1.
 */
function touched(l: Loaded, lanes: readonly Lane[], send: number): number[] {
  const laneOf = (n: number) => (n === NodeID.NodeClient ? -1 : lanes.findIndex((ln) => ln.nodes.includes(n)));
  return [laneOf(l.d.node(send)), laneOf(l.d.peer(send))];
}

/** The canvas x and y of an event's dot. */
function dot(l: Loaded, v: View, size: Size, seq: number, r: CanvasTimelineRenderer): { x: number; y: number } {
  const lane = l.lanes.findIndex((ln) => ln.nodes.includes(l.d.node(seq)));
  // The lanes as the frame drew them: in a freeze-frame a lane without a chain event is a thin row.
  return { x: gutterFor(size.width) + v.vp.x(v.u(l.model.timeOf(seq))), y: r.laneCentre(lane) };
}

/** Rules 1 to 4, 6, 7 and 8 for one frame; `where` names the frame in failures. */
function expectRules(l: Loaded, size: Size, v: View, r: CanvasTimelineRenderer, view: TimelineViewState, where: string, labelCrosser: (send: number) => boolean): void {
  const texts = r.texts;
  const left = gutterFor(size.width);
  const bottom = size.height - noteHeightFor(size.width);
  const pieces = r.arrowPieces;
  const near = (p: { x: number; y: number }, x: number, y: number) => Math.abs(p.x - x) <= 6 && Math.abs(p.y - y) <= 6;
  for (let i = 0; i < texts.length; i++) {
    const a = texts[i];
    if (a === undefined) continue;
    const name = `"${a.text}" ${where}`;
    // Whole, inside the plot, clear of every other label, of badges and of glyphs.
    expect(a.box.x, name).toBeGreaterThanOrEqual(left);
    expect(a.box.x + a.box.w, name).toBeLessThanOrEqual(size.width - RIGHT_PAD);
    expect(a.box.y, name).toBeGreaterThanOrEqual(RULER);
    expect(a.box.y + a.box.h, name).toBeLessThanOrEqual(size.height);
    // (Each check runs as plain code and asserts only when it fails: a frame has thousands of them.)
    for (const b of texts.slice(i + 1)) if (overlaps(a.box, b.box)) expect.fail(`${name} / "${b.text}"`);
    for (const b of r.stepBadges) if (overlaps(a.box, { x: b.x - BADGE_R + 2, y: b.y - BADGE_R + 2, w: 2 * BADGE_R - 4, h: 2 * BADGE_R - 4 })) expect.fail(`${name} on badge ${String(b.n)}`);
    for (const gl of r.glyphs) if (overlaps(a.box, gl)) expect.fail(`${name} on a glyph at ${gl.x.toFixed(0)},${gl.y.toFixed(0)}`);
    // Not on a foreign arrow; on a phone, whose canvas has the narrated step's label and chip alone, they may lie over
    // other arrows on their pills where no place clear of them is left.
    const at = a.seq > 0 ? dot(l, v, size, a.seq, r) : null;
    for (const p of size.width <= NARROW_CANVAS ? [] : pieces) {
      if (a.flight !== undefined && p.send === a.flight) continue;
      if (at !== null && (near(at, p.x0, p.y0) || near(at, p.x1, p.y1))) continue;
      if (segmentHitsBox(p, a.box)) expect.fail(`${name} on message ${String(p.send)}`);
    }
    // A leader is short and crosses no other arrow.
    if (a.leader !== undefined) {
      const from = nearestOnBox(a.box, a.leader.x, a.leader.y);
      expect(Math.hypot(from.x - a.leader.x, from.y - a.leader.y), `leader of ${name}`).toBeLessThanOrEqual(LEADER_MAX + 0.5);
      const line = { x0: from.x, y0: from.y, x1: a.leader.x, y1: a.leader.y };
      for (const p of size.width <= NARROW_CANVAS ? [] : pieces) if (p.send !== a.flight && segmentsCross(p, line)) expect.fail(`leader of ${name} across message ${String(p.send)}`);
    }
    // A note of an arrow cut by the edge with no room in its lanes lies in the row under the lanes.
    if (a.row === true) {
      expect(a.box.y, name).toBeGreaterThanOrEqual(bottom);
      continue;
    }
    // A message's label lies in its own lanes, on or beside its own arrow.
    if (a.flight !== undefined) {
      expect(touched(l, view.lanes, a.flight), name).toContain(r.laneAt(a.box.y + a.box.h / 2, view.lanes.length));
      const own = pieces.filter((p) => p.send === a.flight);
      const gap = Math.min(...own.map((p) => boxToSegment(a.box, p).length));
      expect(gap, `${name} from its arrow`).toBeLessThanOrEqual(LEADER_MAX + 0.5);
      // 12. A label (not a note at a broken end) lies by the part of its arrow near its sender.
      if (a.edge !== true) {
        const near = Math.min(
          ...own.map((q) => {
            // From where the arrow comes into view: a sender before the window's left edge is not on the canvas.
            const k = q.x0 < left && q.x1 > q.x0 ? Math.min(1, (left - q.x0) / (q.x1 - q.x0)) : 0;
            const p = { x0: q.x0 + (q.x1 - q.x0) * k, y0: q.y0 + (q.y1 - q.y0) * k, x1: q.x1, y1: q.y1 };
            const f = Math.min(1, NEAR_REACH_PX / Math.max(1, Math.hypot(p.x1 - p.x0, p.y1 - p.y0)));
            return boxToSegment(a.box, { x0: p.x0, y0: p.y0, x1: p.x0 + (p.x1 - p.x0) * f, y1: p.y0 + (p.y1 - p.y0) * f }).length;
          }),
        );
        if (near > LEADER_MAX + 0.5) expect.fail(`${name} ${near.toFixed(0)} px from the part of its arrow near its sender`);
        // Along its own arrow's span: it starts no more than 12 px left of the arrow's start, and before its end.
        // (Asking only that the label's right edge reach within 12 px of the start would pass a label wholly left of
        // its arrow, such as "DebitCommit to bank2" in the switch's outage.)
        // On a phone, whose canvas labels the narrated arrow alone, it may end at the arrow's start instead.
        const xs = own.flatMap((p) => [p.x0, p.x1]);
        const reach = size.width <= NARROW_CANVAS ? a.box.x + a.box.w : a.box.x;
        if (reach < Math.min(...xs) - 12 - 0.5) expect.fail(`${name} starts left of its arrow's start`);
        if (a.box.x > Math.max(...xs) + 12 + 0.5) expect.fail(`${name} beyond the end of its arrow`);
        // In the axis segment of its arrow's start (where it comes into view), never across a break.
        const start = Math.max(left, Math.min(...own.map((p) => p.x0)));
        const from = Math.max(left, ...r.breaksDrawn.filter((b) => b.x1 <= start + 0.5).map((b) => b.x1));
        const to = Math.min(size.width - RIGHT_PAD, ...r.breaksDrawn.filter((b) => b.x0 >= start - 0.5).map((b) => b.x0));
        if (size.width > NARROW_CANVAS && (a.box.x < from - 0.5 || a.box.x + a.box.w > to + 0.5)) expect.fail(`${name} outside the axis segment its arrow starts in (${from.toFixed(0)} to ${to.toFixed(0)})`);
      }
      // Never in a drawn node-down band its own arrow does not enter: an arrow that starts or ends on the band's
      // edge (sent at the restart) does not enter it (touching the edge is not entering).
      for (const d of r.downBands) {
        if (overlaps(a.box, d) && !own.some((p) => entersBand(p, d))) expect.fail(`${name} in a node-down band its arrow does not enter`);
      }
    }
    // 11. A pill as wide as its text, and no message in flight drawn over it.
    if (a.box.w < a.text.length * advance(a.size) - 0.5) expect.fail(`${name} on a pill narrower than its text`);
    for (const d of r.inFlightDots) if (overlaps(a.box, { x: d.x - 4, y: d.y - 4, w: 8, h: 8 })) expect.fail(`${name} under the dot of message ${String(d.send)}`);
  }
  for (const f of r.faultGlyphs) expect(touched(l, view.lanes, f.send), `glyph of message ${String(f.send)} ${where}`).toContain(r.laneAt(f.y, view.lanes.length));
  // 10. The visible ends of every arrow lie on its own lanes.
  for (const p of pieces) {
    const own = touched(l, view.lanes, p.send);
    for (const [x, y] of [
      [p.x0, p.y0],
      [p.x1, p.y1],
    ] as const) {
      if (x < left || x > size.width - RIGHT_PAD) continue;
      const lane = r.laneAt(y, view.lanes.length);
      if (lane === null || !own.includes(lane)) expect.fail(`an end of message ${String(p.send)} at ${x.toFixed(0)},${y.toFixed(0)} ${where} not on its lanes ${own.join(",")}`);
    }
  }
  // 3. Chips along a lane in time order.
  // (An edge note in the row under the lanes names the first event outside the window: not a chip.)
  const chips = texts.filter((t) => t.seq > 0 && l.d.kind(t.seq) === EventKind.EvTransition && t.box.y < bottom);
  const byLane = new Map<number, typeof chips>();
  for (const c of chips) byLane.set(l.d.node(c.seq), [...(byLane.get(l.d.node(c.seq)) ?? []), c]);
  for (const list of byLane.values()) {
    const sorted = [...list].sort((a, b) => l.model.timeOf(a.seq) - l.model.timeOf(b.seq) || a.seq - b.seq);
    for (let i = 1; i < sorted.length; i++) {
      const a = sorted[i - 1];
      const b = sorted[i];
      if (a === undefined || b === undefined) continue;
      expect(a.box.x + a.box.w / 2, `${a.text} before ${b.text} ${where}`).toBeLessThanOrEqual(b.box.x + b.box.w / 2 + 0.01);
    }
  }
  // 4. A break holds idle time only; in a freeze-frame, the payment's events off the chain too, which it does not draw.
  const warp = v.fit.warp;
  const frozen = view.steps !== null ? view.chain : null;
  for (const q of l.events) {
    if (!isQuiet(l.d.kind(q)) && (frozen === null || frozen.has(q)) && warp.breakAt(l.model.timeOf(q)) !== null) expect.fail(`event ${String(q)} in a break ${where}`);
  }
  expect(warp.breakAt(view.playheadNs), `the playhead in a break ${where}`).toBeNull();
  const nodes = new Set(l.lanes.flatMap((x) => x.nodes));
  for (const c of [...l.model.crashes.filter((x) => nodes.has(x.node)), ...l.model.partitions.filter((x) => nodes.has(x.node) && nodes.has(x.peer))]) {
    const a = l.model.timeOf(c.start);
    const b = l.model.timeOf(c.end);
    // The payment's own events strictly inside the period: an outage with none is the story there and stays whole.
    const inside = l.events.some((q) => l.model.timeOf(q) > a + (b - a) * 0.01 && l.model.timeOf(q) < b - (b - a) * 0.01);
    for (const k of warp.breaks) {
      if (k.from < a && k.to > a) expect.fail(`a break over the start of a down period ${where}`);
      if (k.from < b && k.to > b) expect.fail(`a break over the end of a down period ${where}`);
      // On a phone a payment's view may cut the idle middle of one, its edges beside the break.
      if (!inside && size.width > NARROW_CANVAS && k.from >= a && k.to <= b) expect.fail(`a break inside a down period with nothing else in it ${where}`);
    }
  }
  // 6. A message across a break is one arrow, send to delivery, with its label.
  for (const i of l.model.flightsOf(l.txn)) {
    const send = l.model.flightSend[i] ?? 0;
    const end = l.model.flightEnd[i] ?? 0;
    if (end > l.model.length) continue;
    const ts = l.model.timeOf(send);
    const te = l.model.timeOf(end);
    if (!warp.breaks.some((b) => b.from >= ts && b.to <= te)) continue;
    const xs = left + v.vp.x(v.u(ts));
    const xe = left + v.vp.x(v.u(te));
    if (xs < left || xe > size.width - RIGHT_PAD) continue;
    // A duplicated message has one arrow per delivery.
    const own = pieces.filter((p) => p.send === send && p.end === end);
    if (own.length === 0) continue;
    expect(own, `message ${String(send)} across a break ${where}`).toHaveLength(1);
    expect(Math.abs((own[0]?.x0 ?? 0) - xs), `message ${String(send)} starts at its send ${where}`).toBeLessThan(2);
    if (labelCrosser(send)) expect(texts.some((t) => t.flight === send), `label of message ${String(send)} across a break ${where}`).toBe(true);
  }
  // 7. At least three ticks (two on a phone), none repeated; a tick's label is left out only where the playhead's
  // time stands, which reads that time itself. Ticks are round (expectRoundTicks), so a phone's plot, where a payment's
  // burst may be 150 px for 50 ms, can have room for two only: a third would need a step like 0.005 s, 15 px apart.
  expect(r.ticksDrawn.length + r.ticksUnderPlayhead, `ticks ${where}: ${r.ticksDrawn.join(" ")}`).toBeGreaterThanOrEqual(size.width < NARROW_CANVAS ? 2 : 3);
  expect(r.ticksDrawn.length, `tick labels ${where}`).toBeGreaterThanOrEqual(1);
  expect(new Set(r.ticksDrawn).size).toBe(r.ticksDrawn.length);
  // Tick labels clear of the playhead's time by 8 px and of every break's zigzag by 4 px, and round: each a whole
  // multiple of a 1, 2 or 5 step, so it has at most as many significant digits as that step allows.
  const headBox = r.playheadLabelBox;
  for (const t of r.tickLabels) {
    if (headBox !== null && overlaps(t.box, headBox, 8)) expect.fail(`tick ${t.label} at the playhead's time ${where}`);
    for (const b of r.breaksDrawn) {
      if (t.box.x < b.x1 + 1 + 4 && t.box.x + t.box.w > b.x0 - 1 - 4) expect.fail(`tick ${t.label} at a break ${where}`);
    }
  }
  expectRoundTicks(l, r, v, size, where);
  // 8. Badges (with their 1 px halo) 2 px clear of each other and of the violation's diamond, inside the plot, and
  // a badge set apart from its event has a leader at most 16 px long.
  const outer = BADGE_R + 1;
  const violations = l.events.filter((q) => l.d.kind(q) === EventKind.EvViolation).map((q) => dot(l, v, size, q, r));
  expectDrawnClear(drawnBy(r), where);
  r.stepBadges.forEach((p, i) => {
    for (const q of r.stepBadges.slice(i + 1)) {
      const gap = Math.hypot(p.x - q.x, p.y - q.y) - 2 * outer;
      expect(gap, `badges ${String(p.n)} and ${String(q.n)} ${where}`).toBeGreaterThanOrEqual(BADGE_CLEAR_PX - 0.01);
    }
    for (const d of violations) {
      const gap = diamondDistance({ x: d.x, y: d.y, r: 9 }, p.x, p.y) - outer;
      expect(gap, `badge ${String(p.n)} on the violation ${where}`).toBeGreaterThanOrEqual(2 - 0.01);
    }
    expect(p.x - outer, `badge ${String(p.n)} ${where}`).toBeGreaterThanOrEqual(left);
    expect(p.x + outer, `badge ${String(p.n)} ${where}`).toBeLessThanOrEqual(size.width - RIGHT_PAD);
    if (p.ax !== undefined && p.ay !== undefined) {
      const leader = Math.hypot(p.ax - p.x, p.ay - p.y) - BADGE_R;
      expect(leader, `leader of badge ${String(p.n)} ${where}`).toBeLessThanOrEqual(16 + 0.01);
      // Set apart from its event, a badge goes above it, never below into the note row.
      if (p.y > p.ay + 0.01) expect.fail(`badge ${String(p.n)} below its event ${where}`);
    }
    // Inside the lanes, and clear of every label and note.
    if (p.y + outer > bottom + 0.01) expect.fail(`badge ${String(p.n)} in the note row ${where}`);
    for (const t of texts) {
      const near = nearestOnBox(t.box, p.x, p.y);
      if (Math.hypot(near.x - p.x, near.y - p.y) < outer + 1) expect.fail(`badge ${String(p.n)} touches "${t.text}" ${where}`);
    }
  });
  // The notes under the lanes keep 8 px apart.
  const notes = texts.filter((t) => t.box.y >= bottom).sort((a, b) => a.box.x - b.box.x);
  notes.forEach((a, i) => {
    for (const b of notes.slice(i + 1)) {
      if (Math.abs(a.box.y - b.box.y) < a.box.h && b.box.x - (a.box.x + a.box.w) < 8 - 0.01 && a.box.x - (b.box.x + b.box.w) < 8 - 0.01) {
        expect.fail(`notes "${a.text}" and "${b.text}" closer than 8 px ${where}`);
      }
    }
  });
}

/**
 * Every event of the payment is in view or counted at the edge, and (with `drawn`, the texts of a desktop's canvas)
 * by a note there; a phone's canvas draws no notes, so it passes null.
 */
function expectAccounted(l: Loaded, v: View, stats: RenderStats, drawn: readonly { readonly text: string; readonly breakNote?: boolean }[] | null, where = "at the opening"): void {
  const texts = (drawn ?? []).map((t) => t.text);
  const all = `${where}: ${texts.join(" | ")}`;
  const w = v.fit.window;
  const inView = l.events.filter((q) => v.u(l.model.timeOf(q)) >= v.vp.t0 && v.u(l.model.timeOf(q)) <= v.vp.t1 && (w === undefined || (q >= w.first && q <= w.last))).length;
  expect(stats.before + inView + stats.after, all).toBe(l.events.length);
  if (drawn === null) return;
  if (stats.after > 0) expect(texts.some((t) => t.startsWith(`${String(stats.after)} more`)), `${String(stats.after)} more ${all}`).toBe(true);
  // Arrows without room for a label are summarised.
  if (stats.unlabelled > 0) expect(texts.some((t) => HIDDEN.test(t)), all).toBe(true);
  // Every axis break in view says how much time it cuts, and how many of the payment's timers fire in it.
  const breaks = v.fit.warp.breaks.filter((b) => v.u(b.from) >= v.vp.t0 && v.u(b.from) <= v.vp.t1);
  // (Where the row has no room for the whole note, the span alone: the playhead's line beside the break.)
  const notes = drawn.filter((t) => t.breakNote === true).map((t) => t.text);
  expect(notes.length, `break notes ${all}`).toBe(breaks.length);
  for (const b of breaks) {
    const n = l.events.filter((q) => l.d.kind(q) === EventKind.EvTimer && l.model.timeOf(q) > b.from && l.model.timeOf(q) < b.to).length;
    // A break that cuts a node's outage names it, never "idle".
    const down = l.model.crashes.find((c) => l.lanes.some((ln) => ln.nodes.includes(c.node)) && l.model.timeOf(c.start) < b.to && (c.end > l.model.length || l.model.timeOf(c.end) > b.from));
    if (down !== undefined) {
      expect(notes.some((t) => /^\S+ down(, [\d.]+ \S*s cut)?(, \d+ timers? fired)?$/.test(t)), `the outage's break ${all}`).toBe(true);
      continue;
    }
    expect(notes.some((t) => /^[\d.]+ \S*s$/.test(t) || (n === 0 ? t.endsWith(" idle") : t.endsWith(`, ${String(n)} ${n === 1 ? "timer" : "timers"} fired`))), `${String(n)} timers ${all}`).toBe(true);
  }
}

/** Lanes of the payment alone, or with the other payments' nodes for all traffic. */
function lanesOf(l: Loaded, all: boolean): readonly Lane[] {
  return all ? l.model.lanesWithOthers(l.txn) : l.lanes;
}

/**
 * Step placement misses as measured under ADR 0020, by story and size: views opened at a step (a link or a
 * caption) whose window the payment extends past on both sides, with the step outside 35% to 75% of the plot. Placing
 * every one would cut more of the payment's messages than UNNAMED_ARROW_MISSES allows (docs/STATUS.md, known limitations); the counts
 * may only fall. Also views at a node's restart, or the step after it, without its crash mark: only in the bug story,
 * whose bank is down through most of the payment. The node-down band is in view at every restart, with no misses.
 */
const STEP_PLACEMENT_MISSES: Readonly<Record<string, number>> = {
  "timeout 1366": 110,
  "timeout 1366 first visit": 110,
  "timeout 1440": 108,
  "timeout 1440 first visit": 108,
  "already-credited 1366": 102,
  "already-credited 1366 first visit": 102,
  "already-credited 1440": 106,
  "already-credited 1440 first visit": 106,
  "bug 1366": 124,
  "bug 1366 first visit": 124,
  "bug 1440": 120,
  "bug 1440 first visit": 120,
};

/**
 * Unnamed-arrow misses as measured under ADR 0020, by story and size: views, of every view a reader reaches
 * (views()), where an arrow cut by the edge has no note in full, or the narrated step's arrow or a message in flight
 * has no label, for want of room under rules 1 to 12 and expectRules' span and segment checks. Each is a known limitation (docs/STATUS.md); the counts
 * may only fall.
 */
const UNNAMED_ARROW_MISSES: Readonly<Record<string, number>> = {
  "timeout 1366": 24,
  "timeout 1366 first visit": 24,
  "timeout 1440": 0,
  "timeout 1440 first visit": 0,
  "already-credited 1366": 12,
  "already-credited 1366 first visit": 12,
  "already-credited 1440": 0,
  "already-credited 1440 first visit": 0,
  "bug 1366": 12,
  "bug 1366 first visit": 12,
};

/**
 * A phone's canvas is a compact overview beside the ordered step list: it labels the narrated story step's arrow, where
 * a part of it is in view, and the chip of the state change the step makes, and nothing else (no notes, no other
 * labels). `misses` collects a narrated arrow or chip in view without its label.
 */
function expectCompact(l: Loaded, size: Size, v: View, r: CanvasTimelineRenderer, state: TimelineViewState, where: string, misses: string[]): void {
  expect(noteHeightFor(size.width), "a phone's note row").toBe(0);
  const step = state.narrated ?? null;
  const chip = step === null ? null : narratedChip(l.d, l.events, step);
  for (const t of r.texts) {
    const own = t.flight !== undefined ? step !== null && r.arrowPieces.some((p) => p.send === t.flight && (p.send === step || p.end === step)) : chip !== null && t.seq === chip;
    if (!own) expect.fail(`"${t.text}" on a phone's canvas, narrated step ${String(step)} ${where}`);
  }
  if (step === null) return;
  if (r.arrowPieces.some((p) => p.send === step || p.end === step) && !r.texts.some((t) => t.flight !== undefined)) misses.push(`the narrated step's arrow unlabelled ${where}`);
  if (chip !== null) {
    const t = v.u(l.model.timeOf(chip));
    if (t >= v.vp.t0 && t <= v.vp.t1 && v.fit.warp.breakAt(l.model.timeOf(chip)) === null && !r.texts.some((x) => x.seq === chip)) misses.push(`the narrated step's chip ${String(chip)} missing ${where}`);
  }
}

/** The view state at event `seq` (0: before the first), in either mode, with the story steps the caption bar is on. */
function at(l: Loaded, seq: number, all: boolean): Partial<TimelineViewState> {
  const position = seq > 0 ? seq : (l.events[0] ?? 0);
  return { position, playheadNs: l.model.timeAt(position), allTraffic: all, lanes: lanesOf(l, all), narrated: storyAt(l, position).narrated };
}

/** The story step the caption narrates at `position` (the last at or before it), and the next one (RecorderView). */
function storyAt(l: Loaded, position: number): { narrated: number | null; nextStep: number | null } {
  const narrated = narratedAt(l.steps, position);
  return { narrated, nextStep: l.steps.find((q) => q > position) ?? null };
}

/**
 * Every arrow cut by the window's edge says, beside its cut end, which message it is, where its other end is,
 * and when ("ReserveReply to switch, 1.423 s", "DebitReserve from bank2, 0.090 s"). Checked for every such
 * arrow in every frame, labelled or not: the bug story's late Credit at event 217, unlabelled at 1366 px, would
 * otherwise run into the edge with no note.
 */
function expectEdgeNotes(l: Loaded, size: Size, v: View, r: CanvasTimelineRenderer, where: string, misses: string[]): void {
  const left = gutterFor(size.width);
  const right = size.width - RIGHT_PAD;
  const x = (t: number) => left + v.vp.x(v.u(t));
  const middle = (left + right) / 2;
  for (const p of r.arrowPieces) {
    const send = p.send;
    const tEnd = p.end > l.model.length ? l.model.endNs : l.model.timeOf(p.end);
    const name = msgName(l.d.msg(send));
    const edgeNotes = r.texts.filter((t) => t.flight === send && t.edge === true);
    // A note in the row under the lanes sits in the half of the row at the edge its arrow crosses; in its short form
    // ("Credit →", "← Credit") its tooltip reads it whole.
    for (const t of edgeNotes) {
      if (t.row !== true) continue;
      const leaving = t.text.endsWith("→") || t.text.includes(" to ");
      if (leaving ? t.box.x < middle - 0.01 : t.box.x + t.box.w > middle + 0.01) expect.fail(`the note "${t.text}" away from the edge its arrow crosses ${where}`);
    }
    const notes = edgeNotes.map((t) => r.noteTitleAt(t.box.x + t.box.w / 2, t.box.y + t.box.h / 2) ?? t.text);
    if (x(tEnd) > right + 1 && x(l.model.timeOf(send)) < right) {
      const when = p.end > l.model.length ? "never delivered" : formatAxisPoint(tEnd, l.model.endNs);
      const want = `${name} to ${nodeName(l.d.peer(send))}, ${when}`;
      if (!notes.includes(want)) misses.push(`no note "${want}" ${where}`);
    }
    if (x(l.model.timeOf(send)) < left - 1 && x(tEnd) > left) {
      const want = `${name} from ${nodeName(l.d.node(send))}, ${formatAxisPoint(l.model.timeOf(send), l.model.endNs)}`;
      if (!notes.includes(want)) misses.push(`no note "${want}" ${where}`);
    }
  }
}

/**
 * The arrow of the narrated story step and the payment's messages in flight are labelled wherever a part of
 * them is in view: their labels are placed before every other.
 */
function expectPriorityLabels(l: Loaded, r: CanvasTimelineRenderer, state: TimelineViewState, where: string, misses: string[]): void {
  const steps = [state.narrated ?? null];
  // Named by its label, or by its note in its lanes when it is cut by the edge (the row under the lanes is not beside it).
  const labelled = new Set(r.texts.filter((t) => t.flight !== undefined && t.row !== true).map((t) => t.flight));
  for (const p of r.arrowPieces) {
    const flying = p.send <= state.position && state.position < p.end;
    const step = steps.some((q) => q !== null && (q === p.send || q === p.end));
    // A burst of identical retries is one label with a count ("Pay ×2"), on one of its arrows.
    const burst = r.texts.some((t) => t.flight !== undefined && / ×\d+/.test(t.text) && l.d.msg(t.flight) === l.d.msg(p.send) && Math.abs(t.flight - p.send) < 40);
    if ((flying || step) && !labelled.has(p.send) && !burst) misses.push(`message ${String(p.send)} (${msgName(l.d.msg(p.send))}${flying ? ", in flight" : ", the narrated step"}) unlabelled ${where}`);
  }
}

/** The views of a story a reader reaches at a canvas size: opened at each event of the payment by a link or a narrated step, and every step of playback from the opening; with only the payment drawn and with all traffic. */
function* views(l: Loaded, size: Size): Generator<{ v: View; seq: number; all: boolean; where: string }> {
  // The payment's events, and the story's narrated steps that are not the payment's (a node's crash and restart),
  // which a caption step or a link opens, so the restart is drawn here too.
  const reached = [...new Set([...l.events, ...l.steps])].sort((a, b) => a - b);
  for (const all of [false, true]) {
    const mode = all ? "with all traffic" : "with only the payment";
    yield { v: opening(l, size, 0, lanesOf(l, all)), seq: 0, all, where: `at the opening ${mode}` };
    for (const seq of reached) yield { v: opening(l, size, seq, lanesOf(l, all)), seq, all, where: `opened at event ${String(seq)} ${mode}` };
    let v = opening(l, size, 0, lanesOf(l, all));
    for (const seq of reached) {
      v = follow(l, size, v, seq, all);
      yield { v, seq, all, where: `played to event ${String(seq)} ${mode}` };
    }
  }
}

/**
 * How many arrows of the payment a desktop view may leave to hidden-labels notes, with only the payment drawn:
 * none for the clean payment, the reply lost and the crash; three for the lost Credit and the caught bug. The reply
 * lost leaves one and the crash two at 1366 px, in its first burst (Pay, DebitReserve, ReserveReply within 6 ms).
 * Since a label starts no further left than its arrow, the clean payment leaves up to two at
 * 1366 px (DebitReserve and ReserveReply, beside StatusReply's label, with the playhead on a timer after the
 * payment) and the reply lost two: docs/STATUS.md, known limitations.
 */
function unlabelledLimit(id: string, size: Size): number {
  const target = UNLABELLED_LIMIT[id] ?? 0;
  const reached: Readonly<Record<string, number>> = size.width < 900 ? { clean: 2, "already-credited": 2, recovery: 2 } : { "already-credited": 1 };
  return Math.max(target, reached[id] ?? 0);
}

describe.each(STORIES)("the $id story's focus payment", (s) => {
  const l = load(s);
  const short = l.events.length <= SHORT_PAYMENT;

  it.each(SIZES)("opens fitted and accounted for at $name px", (size) => {
    const v = opening(l, size);
    const first = v.u(l.model.timeOf(l.events[0] ?? 1));
    expect(first).toBeGreaterThanOrEqual(v.vp.t0);
    expect(first).toBeLessThanOrEqual(v.vp.t1);
    const { r, stats } = draw(l, s, size, v);
    // A short payment opens whole: its timers alone fold into breaks, so its messages get the room. A busy one
    // opens on its first burst, the rest counted at the edge; on a phone, a short one too, as whole its labels
    // would not fit beside their arrows.
    if (short && size.width > NARROW_CANVAS) expect(stats.before + stats.after).toBe(0);
    else expect(v.fit.window).toBeDefined();
    expectAccounted(l, v, stats, size.width > NARROW_CANVAS ? r.texts : null);
  });

  it.each(SIZES)("keeps the layout rules in every view a reader reaches at $name px", (size) => {
    const misses: string[] = [];
    const placed: string[] = [];
    const phone = size.width <= NARROW_CANVAS;
    for (const { v, seq, all, where } of views(l, size)) {
      const { r, stats, v: state } = draw(l, s, size, v, at(l, seq, all));
      expectRules(l, size, v, r, state, where, () => seq === 0 && !all && !phone);
      if (phone) expectCompact(l, size, v, r, state, where, misses);
      else {
        expectEdgeNotes(l, size, v, r, where, misses);
        expectPriorityLabels(l, r, state, where, misses);
      }
      if (!all) expectAccounted(l, v, stats, phone ? null : r.texts, where);
      if (seq > 0) {
        // The playhead's event is in view.
        const t = v.u(l.model.timeOf(seq));
        expect(t, where).toBeGreaterThanOrEqual(v.vp.t0);
        expect(t, where).toBeLessThanOrEqual(v.vp.t1);
      }
      const head = gutterFor(size.width) + v.vp.x(v.u(state.playheadNs));
      for (const t of r.texts) {
        // No chip or note sits on the playhead line. An arrow's label may, where it has no room clear of the line
        // beside its arrow, from the arrow's start and in its segment: over the line, rather than unlabelled.
        const arrowLabel = t.flight !== undefined && t.edge !== true;
        if (seq > 0 && !arrowLabel && !(head <= t.box.x - 1 || head >= t.box.x + t.box.w + 1)) expect.fail(`${t.text} on the playhead ${where}`);
        // A chip names an event inside the window: nothing is pinned to an edge. (An edge note in the row under the
        // lanes names the first event outside.)
        if (t.seq > 0 && l.d.kind(t.seq) === EventKind.EvTransition && t.box.y < size.height - noteHeightFor(size.width)) {
          const x = v.u(l.model.timeOf(t.seq));
          if (x < v.vp.t0 || x > v.vp.t1) expect.fail(`${t.text} outside the window ${where}`);
        }
      }
      // Each hidden-labels note names what it leaves out, and no two notes are side by side.
      const notes = r.unlabelledNotes;
      for (const n of notes) {
        const shown = r.texts.find((t) => t.box.x === n.box.x && t.box.y === n.box.y);
        expect([hiddenNote(n.names.length), `${String(n.names.length)} hidden`], where).toContain(shown?.text);
      }
      const xs = notes.map((n) => n.box).sort((p, q) => p.x - q.x);
      for (let i = 1; i < xs.length; i++) {
        const p = xs[i - 1];
        const q = xs[i];
        if (p !== undefined && q !== undefined && q.x - (p.x + p.w) < 24) expect.fail(`two hidden-labels notes side by side ${where}: ${JSON.stringify(xs)}`);
      }
      // On a desktop, with only the payment drawn, every arrow is labelled but for the story's limit.
      if (!all && size.width > NARROW_CANVAS && stats.unlabelled > unlabelledLimit(s.id, size)) {
        expect.fail(`${String(stats.unlabelled)} arrows unlabelled ${where}: ${notes.map((n) => n.names.join(", ")).join("; ")}`);
      }
      expectWindowPlace(l, size, v, r, stats, seq, where, placed);
    }
    // Unnamed arrows: at most the views measured without room for them (UNNAMED_ARROW_MISSES): the count may only fall. On a phone, none.
    const budget = UNNAMED_ARROW_MISSES[`${s.id} ${size.name}`] ?? 0;
    expect(misses.length, misses.slice(0, 6).join("\n")).toBeLessThanOrEqual(budget);
    // Step placement: at most the views measured without one (STEP_PLACEMENT_MISSES). A phone's window is not held to it: its step
    // list, not the canvas, is the primary view of a payment there.
    if (!phone) expect(placed.length, placed.slice(0, 6).join("\n")).toBeLessThanOrEqual(STEP_PLACEMENT_MISSES[`${s.id} ${size.name}`] ?? 0);

  }, SWEEP_TIMEOUT_MS);

  // Every size, as the layout rules; the story names the test, and each failure names its size.
  it.each(SIZES.map((size) => [s.id, size] as const))("draws no overlapping text in any view a reader reaches of %s", (_id, size) => {
    for (const { v, seq, all, where } of views(l, size)) {
      const { r } = draw(l, s, size, v, at(l, seq, all));
      expectNoTextOverlap(drawnBy(r), `${where} at ${size.name} px`);
    }
  }, SWEEP_TIMEOUT_MS);
});

/**
 * A window of a busy payment that the payment extends past on both sides holds the playhead's
 * step between 35% and 75% of the plot, not at its edge; at a node's restart, and the step after it, the node-down band
 * and its crash mark are in view.
 */
function expectWindowPlace(l: Loaded, size: Size, v: View, r: CanvasTimelineRenderer, stats: RenderStats, seq: number, where: string, placed: string[]): void {
  if (seq === 0 || v.fit.window === undefined) return;
  const left = gutterFor(size.width);
  const plot = size.width - RIGHT_PAD - left;
  const x = (left + v.vp.x(v.u(l.model.timeOf(seq))) - left) / plot;
  // A window is placed when a link or a step opens the playhead outside the one drawn; played on, the playhead crosses
  // it until it leaves it.
  if (where.startsWith("opened") && stats.before > 0 && stats.after > 0 && (x < 0.35 || x > 0.75)) placed.push(`the playhead's step at ${(100 * x).toFixed(0)}% of the plot ${where}`);
  const t = l.model.timeOf(seq);
  for (const c of l.model.crashes) {
    if (!l.lanes.some((ln) => ln.nodes.includes(c.node))) continue;
    const up = l.model.timeOf(c.end);
    // The restart, and the first step of the payment after it.
    const after = l.steps.find((q) => q > c.end);
    if (seq !== c.end && seq !== after) continue;
    if (t < up) continue;
    expect(r.downBands.length, `the node-down band at the restart ${where}`).toBeGreaterThan(0);
    // The crash mark too, unless the payment did more while the node was down than two plots can label (the bug
    // story's bank is down for 1.7 s of its retries): counted in STEP_PLACEMENT_MISSES.
    if (!r.bandMarks.some((m) => m.kind === "crash")) placed.push(`no crash mark at the restart ${where}`);
  }
}

/**
 * Every tick is round in its segment of the axis. The ticks between two
 * breaks are whole multiples of one 1, 2 or 5 step (their closest gap, or a
 * half or third of it where the playhead's time hides a tick); a segment's
 * lone tick is a multiple of such a step at least a fifth of the time the
 * segment shows, so a narrow segment never gets a tick like "3.04". The
 * axis outside the fitted extent (beyond a window's last event, where the
 * view reaches the playhead) is at another scale: its own segment.
 */
function expectRoundTicks(l: Loaded, r: CanvasTimelineRenderer, v: View, size: Size, where: string): void {
  const left = gutterFor(size.width);
  const right = size.width - RIGHT_PAD;
  const ext = v.fit.warp.extent;
  const edges = ext === null ? [] : [ext.from, ext.to].map((t) => left + v.vp.x(v.u(t))).filter((x) => x > left && x < right).map((x) => ({ x0: x, x1: x }));
  const breaks = [...r.breaksDrawn, ...edges].sort((a, b) => a.x0 - b.x0);
  const isStep = (s: number) => {
    const m = s / 10 ** Math.floor(Math.log10(s) + 1e-9);
    return [1, 2, 5, 10].some((k) => Math.abs(m - k) < 1e-6);
  };
  const multiple = (ns: number, s: number) => Math.abs(ns / s - Math.round(ns / s)) < 1e-6;
  const nsAt = (x: number) => v.fit.warp.t(v.vp.t0 + (x - left) * v.vp.nsPerPx);
  // A clear gap of 8 px between two tick numbers, even either side of a break.
  const boxes = r.tickLabels.map((t) => t.box).sort((a, b) => a.x - b.x);
  for (let i = 1; i < boxes.length; i++) {
    const [a, b] = [boxes[i - 1], boxes[i]];
    if (a !== undefined && b !== undefined) expect(b.x - (a.x + a.w), `${where}: tick numbers apart`).toBeGreaterThanOrEqual(8);
  }
  const groups = new Map<number, number[]>();
  // A stretch with no round value in it reads the time of its first event: the time of an event of the payment,
  // to the ruler's precision (three decimals of its unit or more).
  const times = new Set(l.events.map((q) => l.model.timeOf(q)));
  for (const t of r.tickLabels) {
    if (!t.exact) continue;
    if (!times.has(t.ns)) expect.fail(`exact tick ${t.label} at no event of the payment ${where}`);
    if (!/\.\d{3,}$/.test(t.label)) expect.fail(`exact tick ${t.label} to fewer than three decimals ${where}`);
  }
  for (const t of r.tickLabels) {
    if (t.exact) continue;
    const x = t.box.x + t.box.w / 2;
    const k = breaks.filter((b) => b.x1 <= x).length;
    groups.set(k, [...(groups.get(k) ?? []), t.ns]);
  }
  for (const [k, list] of groups) {
    const ns = [...list].sort((a, b) => a - b);
    if (ns.length >= 2) {
      const gap = Math.min(...ns.slice(1).map((x, i) => x - (ns[i] ?? 0)));
      const ok = [1, 2, 3].some((d) => isStep(gap / d) && ns.every((x) => multiple(x, gap / d)));
      if (!ok) expect.fail(`ticks ${ns.map((x) => (x / 1e9).toFixed(4)).join(" ")} not round ${where}`);
      continue;
    }
    const only = ns[0] ?? 0;
    const x0 = Math.max(left, breaks[k - 1]?.x1 ?? left);
    const x1 = Math.min(right, breaks[k]?.x0 ?? right);
    const span = nsAt(x1) - nsAt(x0);
    let s = 1;
    while (multiple(only, s * 10) || multiple(only, s * 5) || multiple(only, s * 2)) s = multiple(only, s * 10) ? s * 10 : multiple(only, s * 5) ? s * 5 : s * 2;
    if (s < span / 5) expect.fail(`lone tick ${(only / 1e9).toFixed(4)} not round in a segment of ${(span / 1e9).toFixed(4)} s ${where}`);
  }
}

/**
 * How the recorder's Timeline moves the playhead: the event's own time, with the axis fitted again when a break
 * holds it or it leaves the window of a busy payment.
 */
function follow(l: Loaded, size: Size, v: View, seq: number, all: boolean): View {
  const ns = l.model.timeAt(seq);
  let out = v;
  const w = v.fit.window;
  // A story step past the end of the view of a window is fitted again too.
  const past = l.steps.includes(seq) && v.u(ns) > v.vp.t1;
  if (v.fit.warp.breakAt(ns) !== null || (w !== undefined && (past || ns < w.since || ns >= w.until))) {
    out = view(l, size.width, paymentFit(onLanes(l.model, lanesOf(l, all), l.txn, l.traffic), l.events, plotWidthFor(size.width), ns));
  }
  keepNarrated(l, out, seq);
  out.vp.ensureVisible(out.u(Math.max(firstOf(l, out), Math.min(lastOf(l, out), ns))), FOLLOW_MARGIN);
  return out;
}

/** Rule 9 for one frame: the playhead's line, its label, and the in-flight dots agree. */
function expectPlayhead(l: Loaded, size: Size, v: View, r: CanvasTimelineRenderer, seq: number, where: string): void {
  const ns = l.model.timeOf(seq);
  expect(v.fit.warp.breakAt(ns), `the playhead in a break ${where}`).toBeNull();
  const x = gutterFor(size.width) + v.vp.x(v.u(ns));
  const head = r.playhead;
  if (x < gutterFor(size.width) || x > size.width - RIGHT_PAD) {
    expect(head, where).toBeNull();
    return;
  }
  expect(head, where).not.toBeNull();
  if (head === null) return;
  expect(head.ns, `the playhead's label ${where}`).toBe(ns);
  expect(head.text, where).toBe(formatAxisPoint(ns, l.model.endNs));
  expect(Math.abs(head.x - x), `the playhead's line at the x of its label's time ${where}`).toBeLessThanOrEqual(1);
  for (const d of r.inFlightDots) {
    const own = r.arrowPieces.filter((p) => p.send === d.send);
    const dot: Box = { x: d.x - 1.5, y: d.y - 1.5, w: 3, h: 3 };
    expect(own.some((p) => segmentHitsBox(p, dot)), `the dot of message ${String(d.send)} on its arrow ${where}`).toBe(true);
    // At the playhead, or held at the end of its drawn line (a lost message's cross, the window's edge) before it, or
    // at the start of a line cut by the window's left edge, which starts a few pixels inside the plot after it.
    const held = own.some((p) => (Math.abs(p.x1 - d.x) <= 1 && Math.abs(p.y1 - d.y) <= 1 && p.x1 < head.x) || (Math.abs(p.x0 - d.x) <= 1 && Math.abs(p.y0 - d.y) <= 1 && p.x0 > head.x));
    expect(Math.abs(d.x - head.x) <= 1 || held, `the dot of message ${String(d.send)} at the playhead ${where}`).toBe(true);
  }
}

describe.each(STORIES)("the $id story's playhead", (s) => {
  const l = load(s);
  const first = l.events[0] ?? 1;
  const last = l.events.at(-1) ?? 1;
  describe.each(SIZES)("at $name px", (size) => {
    it.each([
      { mode: "only its payment", all: false },
      { mode: "all traffic", all: true },
    ])("reads one time on its line, its label, and the messages in flight at every event, with $mode", ({ all }) => {
      const lanes = all ? l.model.lanesWithOthers(l.txn) : l.lanes;
      let v = opening(l, size);
      for (let seq = first; seq <= last; seq++) {
        v = follow(l, size, v, seq, all);
        const { r } = draw(l, s, size, v, { position: seq, playheadNs: l.model.timeAt(seq), allTraffic: all, lanes });
        expectPlayhead(l, size, v, r, seq, `at event ${String(seq)}`);
      }
    });
  });
});

describe("the crash story at the switch's restart", () => {
  // A link to event 27 of story 4 at 1366 px labels the chips of the steps the story tells, as at 1440 px, and
  // names the payment's first request out of the switch. INITIATED and DebitReserve's label share one free place,
  // in a 50 px lane: since a label starts no further left than its arrow, the one without it
  // is named in the hidden-labels note (docs/STATUS.md, known limitations).
  const s = STORIES.find((x) => x.id === "recovery");
  if (s === undefined) throw new Error("no recovery story");
  const l = load(s);
  it.each(SIZES.filter((x) => x.width > NARROW_CANVAS))("labels DebitReserve and the story's chips at $name px", (size) => {
    const v = view(l, size.width, paymentFit(onLanes(l.model, l.lanes, l.txn, l.traffic), l.events, plotWidthFor(size.width), l.model.timeAt(27)));
    const { r } = draw(l, s, size, v, at(l, 27, false));
    const texts = r.texts.map((t) => t.text);
    for (const chip of ["PSP_SUBMITTED", "CREDIT_POSTED", "CREDIT_APPLIED"]) expect(texts, chip).toContain(chip);
    const named = r.unlabelledNotes.flatMap((n) => n.names);
    expect([...texts, ...named].some((t) => t.startsWith("DebitReserve")), texts.join(" | ")).toBe(true);
    expect([...texts, ...named]).toContain("INITIATED");
    expect(texts.some((t) => t.startsWith("DebitReserve")) || texts.includes("INITIATED"), texts.join(" | ")).toBe(true);
  });
});

describe("the timeline on a phone", () => {
  const size = SIZES[2];

  it("keeps 270 px of a 338 px canvas for the plot beside the lanes' names and roles", () => {
    expect(size.width).toBe(338);
    expect(plotWidthFor(size.width)).toBeGreaterThanOrEqual(270);
  });

  it("names the client lane's role, app, under its name", () => {
    const s = STORIES.find((x) => x.id === "clean");
    if (s === undefined) throw new Error("no clean story");
    const l = load(s);
    const { r } = draw(l, s, size, opening(l, size), at(l, l.events[0] ?? 0, false));
    const texts = drawnBy(r).texts;
    const client = texts.find((t) => t.text === "client");
    const role = texts.find((t) => t.text === "app");
    expect(client).toBeDefined();
    expect(role?.x).toBe(client?.x);
    expect((role?.y ?? 0) - (client?.y ?? 0)).toBeGreaterThan(8);
  });

  // The narrated step's message is drawn, with a part in view, at every step of playback; the sweep above checks
  // its label and its chip.
  it.each(STORIES)("draws the narrated step's arrow at every step of the $id story", (s) => {
    const l = load(s);
    let v = opening(l, size);
    for (const seq of l.events) {
      v = follow(l, size, v, seq, false);
      const { r } = draw(l, s, size, v, at(l, seq, false));
      const { narrated } = storyAt(l, seq);
      if (narrated === null) continue;
      const kind = l.d.kind(narrated);
      if (kind !== EventKind.EvSend && kind !== EventKind.EvDeliver) continue;
      expect(r.arrowPieces.some((p) => p.send === narrated || p.end === narrated), `the arrow of step ${String(narrated)} at event ${String(seq)}`).toBe(true);
    }
  }, SWEEP_TIMEOUT_MS);

  it.each(STORIES.filter((x) => x.id === "timeout" || x.recorded.violation !== null))("opens the $id story's busy payment on a window around the playhead", (s) => {
    const l = load(s);
    for (const seq of [0, l.events[Math.floor(l.events.length / 2)] ?? 0]) {
      const v = opening(l, size, seq);
      const w = v.fit.window;
      expect(w, `event ${String(seq)}`).toBeDefined();
      if (w === undefined) continue;
      expect(w.last - w.first).toBeLessThan((l.events.at(-1) ?? 0) - (l.events[0] ?? 0));
      // The window serves the playhead's time.
      const ns = l.model.timeAt(seq > 0 ? seq : (l.events[0] ?? 1));
      expect(ns >= w.since && ns < w.until, `event ${String(seq)}`).toBe(true);
    }
  });
});

// Every kind of note (the hidden-labels count, a break's, an edge's, a cut arrow's, the other payments', a band's name)
// says in its tooltip what it stands for, in full; an arrow's label or a state chip needs none.
describe.each(STORIES)("the $id story's notes", (s) => {
  const l = load(s);
  it.each(SIZES.filter((x) => x.width > NARROW_CANVAS).slice(0, 1))("each have a tooltip at $name px", (size) => {
    const kinds = new Set<string>();
    for (const { v, seq, all, where } of views(l, size)) {
      const { r } = draw(l, s, size, v, at(l, seq, all));
      for (const t of r.texts) {
        const note = t.edge === true || t.breakNote === true || (t.flight === undefined && t.seq === 0) || /^(\d+ more\b|← \d+ earlier\b)/.test(t.text);
        if (!note) continue;
        const tip = r.noteTipAt(t.box.x + t.box.w / 2, t.box.y + t.box.h / 2);
        expect(tip, `"${t.text}" ${where}`).toBeTruthy();
        kinds.add(t.edge === true ? "edge" : t.breakNote === true ? "break" : t.text);
      }
    }
    expect(kinds.size).toBeGreaterThan(0);
  }, SWEEP_TIMEOUT_MS);
});

describe("the crash story's outage", () => {
  // The band of the switch's outage keeps its name on every screen, a phone's too.
  const s = STORIES.find((x) => x.id === "recovery");
  if (s === undefined) throw new Error("no recovery story");
  const l = load(s);
  const crash = l.model.crashes[0];

  // Every band in view is named, on the band ("switch down, 0.036 s", "switch down", "down") or in the note
  // of a break that cuts it ("switch down, 0.027 s"), however narrow it is: a band narrower than the 84 px its short
  // name needs, as on a phone, is named too.
  it.each(SIZES.filter((x) => x.width > NARROW_CANVAS))("names the band of the outage wherever it is in view at $name px", (size) => {
    expect(crash).toBeDefined();
    if (crash === undefined) return;
    let checked = 0;
    for (const { v, seq, all, where } of views(l, size)) {
      const x0 = gutterFor(size.width) + v.vp.x(v.u(l.model.timeOf(crash.start)));
      const x1 = gutterFor(size.width) + v.vp.x(v.u(l.model.timeOf(crash.end)));
      if (Math.min(x1, size.width - RIGHT_PAD) <= Math.max(x0, gutterFor(size.width))) continue;
      const { r } = draw(l, s, size, v, at(l, seq, all));
      const named = r.texts.filter((t) => /\bswitch down\b/.test(t.text));
      expect(named.length, `${where}: ${r.texts.map((t) => t.text).join(" | ")}`).toBeGreaterThan(0);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });

  // The band says how long the whole outage lasts ("switch down for 0.036 s"); a break that cuts part of it says how
  // much it cuts ("switch down, 0.027 s cut"), never more than the outage. Until then the band gave the outage's length
  // and the break note its own, both as "switch down, N s", so one outage read as two lengths.
  it.each(SIZES.filter((x) => x.width > NARROW_CANVAS))("gives the outage one length, and a break no more of it, at $name px", (size) => {
    expect(crash).toBeDefined();
    if (crash === undefined) return;
    const outage = l.model.timeOf(crash.end) - l.model.timeOf(crash.start);
    const secs = (n: string, unit: string) => Number(n) * (unit === "s" ? 1 : unit === "ms" ? 1e-3 : 1e-6);
    const seen = { band: 0, cut: 0 };
    for (const { v, seq, all, where } of views(l, size)) {
      const { r } = draw(l, s, size, v, at(l, seq, all));
      for (const t of r.texts) {
        const band = /^switch down for (.+)$/.exec(t.text);
        if (band !== null) {
          expect(band[1], where).toBe(formatAxisSpan(outage, l.model.endNs));
          seen.band++;
        }
        const cut = /^switch down, ([\d.]+) (\S*s) cut/.exec(t.text);
        if (cut !== null) {
          expect(secs(cut[1] ?? "", cut[2] ?? ""), `${t.text} ${where}`).toBeLessThanOrEqual(outage / 1e9 + 5e-4);
          seen.cut++;
        }
        expect(t.text, where).not.toMatch(/^switch down, [\d.]+ \S*s$/);
      }
    }
    expect(seen.band).toBeGreaterThan(0);
  });

  it.each(SIZES)("marks the crash and the restart at the band's edges wherever they are in view at $name px", (size) => {
    expect(crash).toBeDefined();
    if (crash === undefined) return;
    const marks = { crash: 0, restart: 0 };
    for (const { v, seq, all, where } of views(l, size)) {
      const { r } = draw(l, s, size, v, at(l, seq, all));
      for (const [kind, q] of [["crash", crash.start], ["restart", crash.end]] as const) {
        const x = gutterFor(size.width) + v.vp.x(v.u(l.model.timeOf(q)));
        if (x < gutterFor(size.width) || x > size.width - RIGHT_PAD) continue;
        const mark = r.bandMarks.find((m) => m.kind === kind);
        expect(mark, `${kind} ${where}`).toBeDefined();
        expect(Math.abs((mark?.x ?? 0) - x), `${kind} at its time ${where}`).toBeLessThanOrEqual(1);
        marks[kind]++;
      }
    }
    expect(marks.crash).toBeGreaterThan(0);
    expect(marks.restart).toBeGreaterThan(0);
  });
});

describe("a message that leaves the window", () => {
  // Story 2's ReserveReply, delayed 1.33 s, runs to the window's right edge: it says what it is, where it
  // goes, and when.
  const s = STORIES.find((x) => x.id === "timeout");
  if (s === undefined) throw new Error("no timeout story");
  const l = load(s);
  const late = [...l.model.flightsOf(l.txn)].find((i) => l.model.timeOf(l.model.flightEnd[i] ?? 0) - l.model.timeOf(l.model.flightSend[i] ?? 0) > 1e9);
  const send = l.model.flightSend[late ?? 0] ?? 0;

  // On a phone the note may have no room (UNNAMED_ARROW_MISSES counts those views).
  it.each(SIZES.filter((x) => x.width > NARROW_CANVAS))("ends at the edge with a note of the message, its receiver and arrival at $name px", (size) => {
    expect(late).toBeDefined();
    let checked = 0;
    for (const { v, seq, all, where } of views(l, size)) {
      if (all || seq < send || seq >= (l.model.flightEnd[late ?? 0] ?? 0)) continue;
      const { r } = draw(l, s, size, v, at(l, seq, all));
      const own = r.arrowPieces.filter((p) => p.send === send);
      // Cut by the right edge of the plot, whether or not it has a label.
      if (own.length === 0 || v.u(l.model.timeOf(l.model.flightEnd[late ?? 0] ?? 0)) <= v.vp.t1) continue;
      const note = r.texts.find((t) => t.flight === send && t.edge === true && t.text.includes(" to "));
      // Always whole: the message, its receiver, and when it arrives. (A view with no room for it is counted
      // in UNNAMED_ARROW_MISSES.)
      if (note === undefined) continue;
      expect(note.text, where).toMatch(/^ReserveReply to switch, 1\.4\d+ s$/);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });
});

describe.each(STORIES)("the $id story with all traffic", (s) => {
  const l = load(s);
  it.each(SIZES)("draws the selected payment as in focus mode and the others 1 px, 40% opaque, in one hue, with a note that counts them, at $name px", (size) => {
    let checked = 0;
    for (const { v, seq, all, where } of views(l, size)) {
      if (!all) continue;
      const mine = draw(l, s, size, v, at(l, seq, true)).r;
      const strokes = new Map(mine.strokes);
      const background = mine.backgroundStroke;
      // "N messages of M other payments", in that one form at every width (never
      // shortened to "+N of M other payments").
      const notes = mine.texts.filter((t) => / of (\d+ other payments?|other traffic)$/.test(t.text));
      for (const t of notes) expect(t.text, where).toMatch(/^\d+ faint messages? of (\d+ other payments?|other traffic)$/);
      const focus = draw(l, s, size, v, at(l, seq, false)).r;
      for (const [send, st] of focus.strokes) {
        const other = strokes.get(send);
        if (other === undefined) continue;
        expect(other, `message ${String(send)} at event ${String(seq)}`).toEqual(st);
      }
      if (background !== null) {
        expect(background.width).toBe(1);
        expect(background.alpha).toBe(0.4);
        expect(background.color).toBe(palette.textDim);
        // On a phone the other payments' messages are short ticks at their ends, never lines
        // across the lanes through the selected payment's arrows.
        if (size.width <= NARROW_CANVAS) {
          for (const sh of drawnBy(mine).shapes) {
            if (sh.op !== "stroke" || sh.alpha !== 0.4 || sh.style !== palette.textDim) continue;
            for (const run of sh.runs) {
              const [a, b] = run;
              if (a !== undefined && b !== undefined && run.length === 2 && Math.hypot(b.x - a.x, b.y - a.y) > 6.01) expect.fail(`another payment's message drawn ${Math.hypot(b.x - a.x, b.y - a.y).toFixed(0)} px long ${where}`);
            }
          }
        }
        // At the opening, at every desktop width, the note is there; a phone's canvas draws no notes.
        if (seq === 0) expect(notes.length, `the other payments' note ${where}`).toBe(size.width > NARROW_CANVAS ? 1 : 0);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
});

describe("repeated messages", () => {
  it("share one label with a count", () => {
    const s = STORIES.find((x) => x.id === "timeout");
    if (s === undefined) throw new Error("no timeout story");
    const l = load(s);
    {
      const size = TALL_1366;
      // The whole payment, as the "Fit the payment" button shows it (a link opens on a window of it).
      const v = view(l, size.width, wholeFit(onLanes(l.model, l.lanes, l.txn, l.traffic), l.events, plotWidthFor(size.width)));
      const { r } = draw(l, s, size, v, { position: 50, playheadNs: l.model.timeOf(50) });
      const texts = r.texts.map((t) => t.text);
      expect(texts.some((t) => / ×\d+/.test(t))).toBe(true);
      // No two arrow labels close together read the same.
      const arrows = r.texts.filter((t) => t.flight !== undefined);
      for (const a of arrows) {
        for (const b of arrows) if (a !== b && a.text === b.text) expect(Math.abs(a.box.x - b.box.x), a.text).toBeGreaterThan(150);
      }
    }
    const size = SIZES[0];
    // At the measured size, over the playback (labels near the playhead go first, so a count shows while its burst is
    // near it): on the whole payment, where retries crowd, they fold; on the windows playback opens, where each has
    // room, no two labels close together read the same either way.
    let counted = 0;
    let folded = 0;
    const whole = view(l, size.width, wholeFit(onLanes(l.model, l.lanes, l.txn, l.traffic), l.events, plotWidthFor(size.width)));
    let v = opening(l, size);
    for (const seq of l.events) {
      v = follow(l, size, v, seq, false);
      whole.vp.ensureVisible(whole.u(l.model.timeOf(seq)));
      for (const shown of [v, whole]) {
        const { r } = draw(l, s, size, shown, { position: seq, playheadNs: l.model.timeOf(seq) });
        if (shown === whole && r.texts.some((t) => / ×\d+/.test(t.text))) counted++;
        if (shown === whole) folded = Math.max(folded, r.foldedRetries);
        // No two arrow labels close together read the same.
        const arrows = r.texts.filter((t) => t.flight !== undefined);
        for (const a of arrows) {
          for (const b of arrows) if (a !== b && a.text === b.text && Math.abs(a.box.x - b.box.x) <= 150) expect.fail(`${a.text} twice at event ${String(seq)}`);
        }
      }
    }
    expect(folded).toBeGreaterThan(0);
    expect(counted).toBeGreaterThan(0);
  });
});

describe("the caught bug's freeze-frame", () => {
  const s = STORIES.find((x) => x.recorded.violation !== null);
  if (s === undefined) throw new Error("no bug story");
  const l = load(s);
  const vseq = l.index.violations[0] ?? 0;
  const state = new CheckpointIndex(l.d).stateAt(vseq);
  const v = state.violations.find((x) => x.seq === vseq);
  if (v === undefined) throw new Error("no violation");
  const text = explainViolation(v, state, l.index);
  const steps = freezeSteps(l.d, l.captions, l.index.causalChain(vseq), text.cites);
  const seqs = steps.map((x) => x.seq);
  // The recorder highlights every link between the steps (Timeline).
  const chain = l.index.linkingChain(seqs);
  const first = Math.min(...seqs);
  const last = Math.max(...seqs);
  const chainSeqs = [...chain].filter((q) => q >= first && q <= last).sort((a, b) => a - b);
  const frozen = (size: Size) => {
    const fv = view(l, size.width, chainFit(onLanes(l.model, l.lanes, l.txn, l.traffic), chainSeqs, plotWidthFor(size.width), l.events));
    // As the recorder draws it: the violation focused (its ring drawn), the narrated step at the playhead. With the focus
    // drawn, the ring the browser draws around the diamond is checked too.
    return { fv, ...draw(l, s, size, fv, { position: vseq, playheadNs: l.model.timeOf(vseq), steps: new Map(steps.map((x) => [x.seq, x.n])), chain, focus: vseq, narrated: narratedAt(l.steps, vseq) }) };
  };

  // The card's steps cite only what the frozen diagram draws: bank2 came back from its outage before the first step,
  // so the diagram has no outage on it and the card's CancelReply step no longer says "back after its outage" (the
  // payment's story outside the freeze-frame, which draws the outage, still does).
  it.each(SIZES)("names an outage in its steps only where it draws one, at $name px", (size) => {
    const { r } = frozen(size);
    const cancel = steps.find((x) => l.d.kind(x.seq) === EventKind.EvSend && msgName(l.d.msg(x.seq)) === "CancelReply");
    expect(cancel?.text).toBe("bank2 answers CANCELLED (CancelReply).");
    expect(l.captions.find((c) => c.seq === cancel?.seq)?.text).toContain("back after its outage");
    if (steps.some((x) => x.text.includes("outage"))) expect(r.downBands.length).toBeGreaterThan(0);
    if (r.downBands.length === 0) for (const x of steps) expect(x.text).not.toContain("outage");
  });

  it("joins every step to the next by highlighted links", () => {
    for (const q of seqs) expect(chain.has(q)).toBe(true);
    // Every message whose delivery is on the chain was sent on it too, so the chain has no gaps.
    for (const q of chain) {
      if (l.d.kind(q) === EventKind.EvDeliver) expect(chain.has(l.d.causeSeq(q)), `delivery ${String(q)}`).toBe(true);
    }
  });

  it.each(SIZES.filter((x) => x.width > NARROW_CANVAS))("labels every arrow of its chain, and only its chain, by the layout rules, at $name px", (size) => {
    const { fv, r, stats, v: st } = frozen(size);
    // The chain's arrows go first, in causal order, so the bug's own CreditCancel is labelled.
    expectRules(l, size, fv, r, st, "in the freeze-frame", (send) => chain.has(send));
    // Chips name chain events only.
    for (const t of r.texts) if (t.seq > 0 && l.d.kind(t.seq) === EventKind.EvTransition) expect(chain.has(t.seq), t.text).toBe(true);
    // Every message of the chain is labelled.
    const flights = [...l.model.flightsOf(s.focusTxn)].filter((i) => chain.has(l.model.flightSend[i] ?? 0) && chain.has(l.model.flightEnd[i] ?? 0));
    const cancel = flights.map((i) => l.model.flightSend[i] ?? 0).find((q) => msgName(l.d.msg(q)) === "CreditCancel");
    expect(cancel, "the chain's CreditCancel").toBeDefined();
    expect(r.texts.some((t) => t.flight === cancel && t.text.startsWith("CreditCancel")), "CreditCancel labelled").toBe(true);
    expect(stats.labels, r.texts.map((t) => t.text).join(" | ")).toBe(flights.length);
    expect(stats.unlabelled).toBe(0);
  });

  it("labels only the narrated step on a phone, by the layout rules", () => {
    const size = SIZES[2];
    const { fv, r, v: st } = frozen(size);
    expectRules(l, size, fv, r, st, "in the freeze-frame", () => false);
    const misses: string[] = [];
    expectCompact(l, size, fv, r, st, "in the freeze-frame", misses);
    expect(misses).toEqual([]);
  });

  it.each(SIZES)("draws its chain alone, each break counting what it holds and each stretch reading a time, at $name px", (size) => {
    const { fv, r } = frozen(size);
    // No fragments of the payment off the chain: those messages and events are left out, or counted in a break.
    for (const p of r.arrowPieces) expect(chain.has(p.send), `message ${String(p.send)} off the chain`).toBe(true);
    const texts = r.texts.map((t) => t.text);
    const breaks = fv.fit.warp.breaks.filter((b) => fv.u(b.from) >= fv.vp.t0 && fv.u(b.from) <= fv.vp.t1);
    // (A phone's canvas draws no notes.)
    for (const b of size.width > NARROW_CANVAS ? breaks : []) {

      const n = l.events.filter((q) => !chain.has(q) && l.model.timeOf(q) > b.from && l.model.timeOf(q) < b.to).length;
      const note = n === 0 ? / idle$/ : new RegExp(`, ${String(n)} other ${n === 1 ? "event" : "events"}$`);

      expect(texts.some((t) => note.test(t)), `a break holding ${String(n)} events: ${texts.join(" | ")}`).toBe(true);
    }
    // Adjacent breaks with no step between them are one break.
    for (let i = 1; i < breaks.length; i++) {
      const [a, b] = [breaks[i - 1], breaks[i]];
      if (a === undefined || b === undefined) continue;
      expect(chainSeqs.some((q) => l.model.timeOf(q) >= a.to && l.model.timeOf(q) <= b.from), `a stretch without a step between breaks ${String(i)}`).toBe(true);
    }
    // Every stretch between breaks that holds a step reads a time: a tick in it, or the playhead's time.
    const left = gutterFor(size.width);
    const edges = [left, ...r.breaksDrawn.flatMap((b) => [b.x0, b.x1]), size.width - RIGHT_PAD];
    for (let i = 0; i + 1 < edges.length; i += 2) {
      const a = edges[i] ?? 0;
      const b = edges[i + 1] ?? 0;
      if (!chainSeqs.some((q) => (x => x >= a && x <= b)(left + fv.vp.x(fv.u(l.model.timeOf(q)))))) continue;
      const reads = r.tickLabels.some((t) => t.box.x + t.box.w / 2 >= a && t.box.x + t.box.w / 2 <= b) || (r.playhead !== null && r.playhead.x >= a && r.playhead.x <= b);
      expect(reads, `the stretch from ${a.toFixed(0)} to ${b.toFixed(0)} px: ${r.ticksDrawn.join(" ")}`).toBe(true);
    }
  });

  it.each(SIZES.filter((x) => x.width > NARROW_CANVAS))("keeps the faults in its labels and labels or counts its timers, at $name px", (size) => {
    const { r } = frozen(size);
    // A delayed or lost message's label keeps its fault in its shorter forms ("CancelReply (delayed)"); only where
    // none of those has room is it the name alone. The bug's CancelReply, step 3, keeps its fault at these sizes.
    const faulted = (t: { flight?: number }) => {
      const status = l.model.flightStatus[l.model.flightSend.indexOf(t.flight ?? 0)];
      return status === FlightStatus.Delayed || status === FlightStatus.Dropped;
    };
    const cancel = r.texts.find((t) => t.flight !== undefined && t.text.startsWith("CancelReply") && faulted(t));
    expect(cancel?.text, "the delayed CancelReply").toMatch(/delayed/);
    // Every timer of the chain in view has its label, or is named in a hidden-labels note.
    const named = r.unlabelledNotes.flatMap((n) => n.names);
    for (const q of chainSeqs) {
      if (l.d.kind(q) !== EventKind.EvTimer) continue;
      const name = timerName(l.d.result(q));
      expect(r.texts.some((t) => t.text.startsWith(name)) || named.some((x) => x.startsWith(name)), `${name} labelled or counted`).toBe(true);
    }
  });

  it.each(SIZES)("draws a lane without a chain event as a thin named row, so the chain's lanes have the height, at $name px", (size) => {
    const { r } = frozen(size);
    const used = new Set([...chain].map((q) => l.d.node(q)));
    const rows = r.laneRows;
    expect(rows.length).toBe(l.lanes.length + 1);
    const thin = [used.has(NodeID.NodeClient) ? null : 0, ...l.lanes.map((ln, i) => (ln.nodes.some((n) => used.has(n)) ? null : i + 1))].filter((i) => i !== null);
    // The bug's chain never touches the client's lane or the PSP's.
    expect(thin.length, "thin rows").toBeGreaterThan(0);
    for (const [i, row] of rows.entries()) {
      const h = row.bottom - row.top;
      if (thin.includes(i)) expect(h, `row ${String(i)}`).toBe(THIN_ROW_PX);
      else expect(h, `row ${String(i)}`).toBeGreaterThan(THIN_ROW_PX * 2);
    }
  });

  it("draws the late Credit as one arrow from its send to its delivery, labelled in the segment of its send", () => {
    const { r } = frozen(SIZES[0]);
    // Its label keeps to the segment of its send: with its delay ("Credit, delayed 2.59 s") where
    // that segment has room, else its fault or its name alone; the break notes say how long the axis cuts out.
    const late = r.texts.find((t) => t.flight !== undefined && /^Credit(,? .*delayed.*)?$/.test(t.text));
    expect(late, r.texts.map((t) => t.text).join(" | ")).toBeDefined();
  });

  it.each(SIZES)("spreads the steps over the plot: no two steps' events closer than a badge at $name px", (size) => {
    const { fv } = frozen(size);
    const xs = [...new Set(seqs.map((q) => fv.vp.x(fv.u(l.model.timeOf(q)))))].sort((a, b) => a - b);
    // Events at one instant share a point; distinct instants are at least a badge apart.
    for (let i = 1; i < xs.length; i++) expect((xs[i] ?? 0) - (xs[i - 1] ?? 0)).toBeGreaterThan(16);
  });

  it.each(SIZES)("numbers its chain in order, each step on its own arrow or event, at $name px", (size) => {
    const { r } = frozen(size);
    const badges = r.stepBadges;
    expect(badges.map((x) => x.n)).toEqual(steps.map((x) => x.n));
    const box = (x: { x: number; y: number }): Box => ({ x: x.x - 8, y: x.y - 8, w: 16, h: 16 });
    for (let i = 0; i < badges.length; i++) {
      const p = badges[i];
      if (p === undefined) continue;
      for (const q of badges.slice(i + 1)) {
        // Badges that share a callout row read in numeric order, left to right.
        if (q.y === p.y && p.ax !== undefined && q.ax !== undefined) expect(q.x, `badges ${String(p.n)} and ${String(q.n)}`).toBeGreaterThan(p.x);
      }
    }
    for (const b of badges) {
      const seq = steps.find((x) => x.n === b.n)?.seq ?? 0;
      const kind = l.d.kind(seq);
      const own = r.arrowPieces.filter((p) => (kind === EventKind.EvSend ? p.send === seq : p.end === seq));
      const centre: Box = { x: b.x - 1, y: b.y - 1, w: 2, h: 2 };
      if ((kind === EventKind.EvSend || kind === EventKind.EvDeliver) && own.length > 0) {
        // A message's step sits on that message's arrow.
        expect(own.some((p) => segmentHitsBox(p, centre)), `badge ${String(b.n)} on its arrow`).toBe(true);
      } else if (b.ax === undefined) {
        // Any other step sits on its event, and no other message's line passes through it.
        for (const p of r.arrowPieces) {
          if (p.send === seq || p.end === seq) continue;
          const meets = [p.x0, p.x1].some((x, k) => Math.abs(x - b.x) < 10 && Math.abs((k === 0 ? p.y0 : p.y1) - b.y) < 10);
          if (!meets) expect(segmentHitsBox(p, box(b)), `badge ${String(b.n)} on message ${String(p.send)}`).toBe(false);
        }
      }
    }
  });
});
