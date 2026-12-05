import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { EventKind } from "../../gen/constants.ts";
import { STORIES, storyUrl, type StoryInfo } from "../../fixtures/catalog.ts";
import { explainViolation } from "../model/explain.ts";
import { narrate } from "../narration/narrate.ts";
import { freezeSteps } from "../narration/steps.ts";
import { CheckpointIndex } from "../state/checkpoints.ts";
import { TraceIndex } from "../state/traceIndex.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import { defaultFit } from "./fit.ts";
import { overlaps, type Box } from "./labels.ts";
import { TimelineModel } from "./model.ts";
import { CanvasTimelineRenderer, gutterFor, plotWidthFor, type TimelinePalette, type TimelineViewState } from "./renderer.ts";
import { READABLE_BIN_PX, READABLE_MARKS, TimelineViewport, densestWindow, seqRange } from "./viewport.ts";

// The bundled stories, laid out the way the recorder opens them, at the
// timeline's width on a 1366 px screen and on a 390 px phone: every label
// that is drawn is whole, inside the plot, and clear of every other one,
// and the view accounts for every event of the focus payment.

/** A 2D context that draws nothing; text is measured at 6.6 px per character. */
function fakeContext(): CanvasRenderingContext2D {
  const props: Record<string, unknown> = {};
  return new Proxy(props, {
    get(target, key) {
      if (typeof key !== "string") return undefined;
      if (key in target) return target[key];
      if (key === "canvas") return undefined;
      return () => undefined;
    },
    set(target, key, value) {
      if (typeof key === "string") target[key] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

const palette: TimelinePalette = {
  bg: "#000", laneBg: "#111", laneBgAlt: "#121", grid: "#222", text: "#fff", textDim: "#aaa",
  lanes: ["#a00", "#0a0", "#00a", "#aa0"], delivered: "#fff", dropped: "#f00", duplicate: "#fa0",
  delayed: "#0af", violation: "#f0f", highlight: "#ff0", playhead: "#fff", partition: "#333", crash: "#311",
  font: "monospace",
};

/** Canvas sizes of the timeline: at 1366 px (beside the story panel) and at 390 px. */
const SIZES = [
  { name: "1366", width: 920, height: 300 },
  { name: "390", width: 342, height: 320 },
] as const;
const RULER = 26;
const RIGHT_PAD = 12;

function load(s: StoryInfo) {
  const b = readFileSync(fileURLToPath(storyUrl(s)));
  const d = new BinaryTraceDecoder(new Uint8Array(b).buffer);
  const index = new TraceIndex(d);
  return { d, index, model: new TimelineModel(d), events: index.eventsOf(s.focusTxn) };
}

type Loaded = ReturnType<typeof load>;

function draw(l: Loaded, s: StoryInfo, size: (typeof SIZES)[number], vp: TimelineViewport, over: Partial<TimelineViewState> = {}) {
  const r = new CanvasTimelineRenderer(fakeContext(), null);
  r.setModel(l.model);
  r.resize(size.width, size.height, 1);
  const position = l.events[0] ?? 0;
  const stats = r.render({
    position,
    playheadNs: l.model.timeOf(position),
    t0: vp.t0,
    nsPerPx: vp.nsPerPx,
    lanes: l.model.lanesFor(s.focusTxn),
    selectedTxn: s.focusTxn,
    paymentEvents: l.events,
    allTraffic: false,
    focus: null,
    chain: null,
    steps: null,
    inFlight: true,
    palette,
    ...over,
  });
  return { r, stats };
}

function viewport(l: Loaded, width: number, from: number, to: number): TimelineViewport {
  const vp = new TimelineViewport(l.model.startNs, l.model.endNs);
  vp.setWidth(plotWidthFor(width));
  vp.fit(from, to);
  return vp;
}

/** No two drawn texts overlap, and each lies inside the plot: right of the lane names, below the ruler. */
function expectClear(texts: readonly { box: Box; text: string }[], width: number, height: number): void {
  const left = gutterFor(width);
  for (let i = 0; i < texts.length; i++) {
    const a = texts[i];
    if (a === undefined) continue;
    expect(a.box.x, a.text).toBeGreaterThanOrEqual(left);
    expect(a.box.x + a.box.w, a.text).toBeLessThanOrEqual(width - RIGHT_PAD);
    expect(a.box.y, a.text).toBeGreaterThanOrEqual(RULER);
    expect(a.box.y + a.box.h, a.text).toBeLessThanOrEqual(height);
    for (const b of texts.slice(i + 1)) expect(overlaps(a.box, b.box), `${a.text} / ${b.text}`).toBe(false);
  }
}

describe.each(STORIES)("the $id story's focus payment", (s) => {
  const l = load(s);

  it.each(SIZES)("opens fitted, legible, and accounted for at $name px", (size) => {
    const plot = plotWidthFor(size.width);
    const fit = defaultFit(l.model, l.events, plot);
    if (fit === null) throw new Error("no fit");
    const vp = viewport(l, size.width, fit[0], fit[1]);
    // The payment's first event is in view, and its labelled events are no denser than a reader can follow.
    const first = l.model.timeOf(l.events[0] ?? 1);
    expect(first).toBeGreaterThanOrEqual(vp.t0);
    expect(first).toBeLessThanOrEqual(vp.t1);
    const d = l.d;
    const marks = l.events
      .filter((q) => [EventKind.EvSend, EventKind.EvTransition, EventKind.EvViolation].includes(d.kind(q) as never))
      .map((q) => l.model.timeOf(q))
      .filter((t) => t >= vp.t0 && t <= vp.t1);
    expect(densestWindow(marks, READABLE_BIN_PX * vp.nsPerPx)).toBeLessThanOrEqual(READABLE_MARKS);

    const { r, stats } = draw(l, s, size, vp);
    expectClear(r.texts, size.width, size.height);
    // Every event of the payment is in view or counted by a note at the edge.
    const inView = l.events.filter((q) => l.model.timeOf(q) >= vp.t0 && l.model.timeOf(q) <= vp.t1).length;
    expect(stats.before + inView + stats.after).toBe(l.events.length);
    const texts = r.texts.map((t) => t.text);
    if (stats.after > 0) expect(texts.some((t) => t.startsWith(`${String(stats.after)} more`))).toBe(true);
    // Arrows without room for a label are summarised.
    if (stats.unlabelled > 0) expect(texts.some((t) => /^\+\d+ more$/.test(t))).toBe(true);
  });

  it.each(SIZES)("opens a link to a later event with that event in view at $name px", (size) => {
    const plot = plotWidthFor(size.width);
    for (const at of [l.events[Math.floor(l.events.length * 0.5)] ?? 1, l.events[Math.floor(l.events.length * 0.8)] ?? 1]) {
      const fit = defaultFit(l.model, l.events, plot, at);
      if (fit === null) throw new Error("no fit");
      const vp = viewport(l, size.width, fit[0], fit[1]);
      const t = l.model.timeOf(at);
      expect(t, `event ${String(at)}`).toBeGreaterThanOrEqual(vp.t0);
      expect(t, `event ${String(at)}`).toBeLessThanOrEqual(vp.t1);
    }
  });

  it.each(SIZES)("stays legible at every step of its playback at $name px", (size) => {
    const plot = plotWidthFor(size.width);
    const fit = defaultFit(l.model, l.events, plot);
    if (fit === null) throw new Error("no fit");
    const vp = viewport(l, size.width, fit[0], fit[1]);
    for (const seq of l.events) {
      vp.ensureVisible(l.model.timeOf(seq));
      const { r } = draw(l, s, size, vp, { position: seq, playheadNs: l.model.timeOf(seq) });
      expectClear(r.texts, size.width, size.height);
    }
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
  const steps = freezeSteps(l.d, narrate(l.d, l.index, s.focusTxn), l.index.causalChain(vseq), text.cites);
  const seqs = steps.map((x) => x.seq);

  it.each(SIZES)("numbers its chain in order and labels it without overlaps at $name px", (size) => {
    const [a, b] = seqRange(l.model, { from: Math.min(...seqs), to: Math.max(...seqs) });
    const vp = viewport(l, size.width, a, b);
    const { r } = draw(l, s, size, vp, {
      position: vseq,
      playheadNs: l.model.timeOf(vseq),
      steps: new Map(steps.map((x) => [x.seq, x.n])),
      chain: new Set(l.index.causalChain(vseq)),
    });
    expectClear(r.texts, size.width, size.height);
    const badges = r.stepBadges;
    expect(badges.map((x) => x.n)).toEqual(steps.map((x) => x.n));
    const box = (x: { x: number; y: number }): Box => ({ x: x.x - 8, y: x.y - 8, w: 16, h: 16 });
    for (let i = 0; i < badges.length; i++) {
      const p = badges[i];
      if (p === undefined) continue;
      for (const q of badges.slice(i + 1)) {
        expect(overlaps(box(p), box(q)), `badges ${String(p.n)} and ${String(q.n)}`).toBe(false);
        // Badges that share a row read in numeric order, left to right.
        if (q.y === p.y) expect(q.x, `badges ${String(p.n)} and ${String(q.n)}`).toBeGreaterThan(p.x);
      }
    }
  });
});
