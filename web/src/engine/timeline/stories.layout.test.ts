import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { EventKind, NodeID } from "../../gen/constants.ts";
import { STORIES, storyUrl, type StoryInfo } from "../../fixtures/catalog.ts";
import { explainViolation } from "../model/explain.ts";
import { narrate } from "../narration/narrate.ts";
import { freezeSteps } from "../narration/steps.ts";
import { CheckpointIndex } from "../state/checkpoints.ts";
import { TraceIndex } from "../state/traceIndex.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import { chainFit, defaultFit, type ViewFit } from "./fit.ts";
import { overlaps, segmentHitsBox, type Box } from "./labels.ts";
import { TimelineModel } from "./model.ts";
import { CanvasTimelineRenderer, gutterFor, plotWidthFor, type TimelinePalette, type TimelineViewState } from "./renderer.ts";
import { READABLE_BIN_PX, READABLE_MARKS, TimelineViewport, densestWindow } from "./viewport.ts";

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
const RULER = 32;
const RIGHT_PAD = 12;
/** A payment with at most this many events has every arrow labelled at 1366 px. */
const SHORT_PAYMENT = 40;

function load(s: StoryInfo) {
  const b = readFileSync(fileURLToPath(storyUrl(s)));
  const d = new BinaryTraceDecoder(new Uint8Array(b).buffer);
  const index = new TraceIndex(d);
  return { d, index, model: new TimelineModel(d), events: index.eventsOf(s.focusTxn) };
}

type Loaded = ReturnType<typeof load>;

/** A viewport over a fitted view, as the recorder's Timeline builds it. */
interface View {
  readonly vp: TimelineViewport;
  readonly fit: ViewFit;
  /** The view's axis position of a virtual time. */
  readonly u: (t: number) => number;
}

function draw(l: Loaded, s: StoryInfo, size: (typeof SIZES)[number], view: View, over: Partial<TimelineViewState> = {}) {
  const r = new CanvasTimelineRenderer(fakeContext(), null);
  r.setModel(l.model);
  r.resize(size.width, size.height, 1);
  const position = l.events[0] ?? 0;
  const stats = r.render({
    position,
    playheadNs: l.model.timeOf(position),
    t0: view.vp.t0,
    nsPerPx: view.vp.nsPerPx,
    warp: view.fit.warp,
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

function view(l: Loaded, width: number, fit: ViewFit | null): View {
  if (fit === null) throw new Error("no fit");
  const vp = new TimelineViewport(fit.warp.u(l.model.startNs), fit.warp.u(l.model.endNs));
  vp.setWidth(plotWidthFor(width));
  vp.fit(fit.from, fit.to);
  return { vp, fit, u: (t) => fit.warp.u(t) };
}

function opening(l: Loaded, size: (typeof SIZES)[number], at = 0): View {
  return view(l, size.width, defaultFit(l.model, l.events, plotWidthFor(size.width), at));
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

/** The lanes a message touches, in the drawn lane order; the client's lane is -1. */
function touched(l: Loaded, s: StoryInfo, send: number): number[] {
  const lanes = l.model.lanesFor(s.focusTxn);
  const laneOf = (n: number) => (n === NodeID.NodeClient ? -1 : lanes.findIndex((ln) => ln.nodes.includes(n)));
  return [laneOf(l.d.node(send)), laneOf(l.d.peer(send))];
}

/** Every message's label and every lost or delayed glyph sits in the lane of the sender or the receiver. */
function expectOnOwnLanes(l: Loaded, s: StoryInfo, r: CanvasTimelineRenderer, where: string): void {
  const n = l.model.lanesFor(s.focusTxn).length;
  for (const t of r.texts) {
    if (t.flight === undefined) continue;
    const lane = r.laneAt(t.box.y + t.box.h / 2, n);
    expect(touched(l, s, t.flight), `"${t.text}" ${where}`).toContain(lane);
  }
  for (const f of r.faultGlyphs) {
    expect(touched(l, s, f.send), `glyph of message ${String(f.send)} ${where}`).toContain(r.laneAt(f.y, n));
  }
}

describe.each(STORIES)("the $id story's focus payment", (s) => {
  const l = load(s);

  it.each(SIZES)("opens fitted, legible, and accounted for at $name px", (size) => {
    const v = opening(l, size);
    // The payment's first event is in view, and its labelled events are no denser than a reader can follow.
    const first = v.u(l.model.timeOf(l.events[0] ?? 1));
    expect(first).toBeGreaterThanOrEqual(v.vp.t0);
    expect(first).toBeLessThanOrEqual(v.vp.t1);
    const d = l.d;
    const marks = l.events
      .filter((q) => [EventKind.EvSend, EventKind.EvTransition, EventKind.EvViolation].includes(d.kind(q) as never))
      .map((q) => v.u(l.model.timeOf(q)))
      .filter((t) => t >= v.vp.t0 && t <= v.vp.t1);
    expect(densestWindow(marks, READABLE_BIN_PX * v.vp.nsPerPx)).toBeLessThanOrEqual(READABLE_MARKS);

    const { r, stats } = draw(l, s, size, v);
    expectClear(r.texts, size.width, size.height);
    expectOnOwnLanes(l, s, r, "at the opening");
    // Every event of the payment is in view or counted by a note at the edge.
    const inView = l.events.filter((q) => v.u(l.model.timeOf(q)) >= v.vp.t0 && v.u(l.model.timeOf(q)) <= v.vp.t1).length;
    expect(stats.before + inView + stats.after).toBe(l.events.length);
    const texts = r.texts.map((t) => t.text);
    if (stats.after > 0) expect(texts.some((t) => t.startsWith(`${String(stats.after)} more`))).toBe(true);
    // Arrows without room for a label are summarised.
    if (stats.unlabelled > 0) expect(texts.some((t) => /^\+\d+ unlabelled$/.test(t))).toBe(true);
    // Every axis break says how much time it cuts.
    const breaks = v.fit.warp.breaks.filter((b) => v.u(b.from) >= v.vp.t0 && v.u(b.from) <= v.vp.t1);
    expect(texts.filter((t) => / idle$| events?$/.test(t)).length).toBe(breaks.length);
  });

  it.each(SIZES)("opens a link to a later event with that event in view at $name px", (size) => {
    for (const at of [l.events[Math.floor(l.events.length * 0.5)] ?? 1, l.events[Math.floor(l.events.length * 0.8)] ?? 1]) {
      const v = opening(l, size, at);
      const t = v.u(l.model.timeOf(at));
      expect(t, `event ${String(at)}`).toBeGreaterThanOrEqual(v.vp.t0);
      expect(t, `event ${String(at)}`).toBeLessThanOrEqual(v.vp.t1);
    }
  });

  it.each(SIZES)("stays legible at every step of its playback at $name px", (size) => {
    const v = opening(l, size);
    for (const seq of l.events) {
      v.vp.ensureVisible(v.u(l.model.timeOf(seq)));
      const { r } = draw(l, s, size, v, { position: seq, playheadNs: l.model.timeOf(seq) });
      expectClear(r.texts, size.width, size.height);
      expectOnOwnLanes(l, s, r, `at event ${String(seq)}`);
      const head = gutterFor(size.width) + v.vp.x(v.u(l.model.timeOf(seq)));
      for (const t of r.texts) {
        // No label sits on the playhead line.
        expect(head <= t.box.x - 1 || head >= t.box.x + t.box.w + 1, `${t.text} at event ${String(seq)}`).toBe(true);
        // A chip names an event inside the window: nothing is pinned to an edge.
        if (t.seq > 0 && l.d.kind(t.seq) === EventKind.EvTransition && !/earlier|more/.test(t.text)) {
          const x = v.u(l.model.timeOf(t.seq));
          expect(x, t.text).toBeGreaterThanOrEqual(v.vp.t0);
          expect(x, t.text).toBeLessThanOrEqual(v.vp.t1);
        }
      }
      // The ruler keeps at least three labelled ticks, even on a phone.
      expect(r.ticksDrawn.length, `ticks at event ${String(seq)}: ${r.ticksDrawn.join(" ")}`).toBeGreaterThanOrEqual(3);
      expect(new Set(r.ticksDrawn).size).toBe(r.ticksDrawn.length);
    }
  });

  if (l.events.length <= SHORT_PAYMENT) {
    it("labels every arrow of a short payment at 1366 px, clear of the other arrows", () => {
      const size = SIZES[0];
      const v = opening(l, size);
      // Nothing of the payment is left outside the opening view.
      const { r, stats } = draw(l, s, size, v);
      expect(stats.before + stats.after).toBe(0);
      expect(stats.unlabelled).toBe(0);
      for (const t of r.texts) {
        if (t.flight === undefined) continue;
        for (const p of r.arrowPieces) {
          if (p.send !== t.flight) expect(segmentHitsBox(p, t.box), `"${t.text}" on message ${String(p.send)}`).toBe(false);
        }
      }
    });
  }
});

describe("the timeline on a phone", () => {
  it("labels only the arrows nearest the playhead", () => {
    const s = STORIES.find((x) => x.id === "timeout");
    if (s === undefined) throw new Error("no timeout story");
    const l = load(s);
    const size = SIZES[1];
    const v = opening(l, size);
    for (const seq of l.events) {
      v.vp.ensureVisible(v.u(l.model.timeOf(seq)));
      const { stats } = draw(l, s, size, v, { position: seq, playheadNs: l.model.timeOf(seq) });
      expect(stats.labels + stats.unlabelled).toBeLessThanOrEqual(3);
    }
  });
});

describe("repeated messages", () => {
  it("share one label with a count", () => {
    const s = STORIES.find((x) => x.id === "timeout");
    if (s === undefined) throw new Error("no timeout story");
    const l = load(s);
    const size = SIZES[0];
    const v = opening(l, size);
    const { r } = draw(l, s, size, v, { position: 50, playheadNs: l.model.timeOf(50) });
    const texts = r.texts.map((t) => t.text);
    expect(texts.some((t) => / ×\d+$/.test(t))).toBe(true);
    // No two arrow labels close together read the same.
    const arrows = r.texts.filter((t) => t.flight !== undefined);
    for (const a of arrows) {
      for (const b of arrows) if (a !== b && a.text === b.text) expect(Math.abs(a.box.x - b.box.x), a.text).toBeGreaterThan(150);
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
  // The recorder highlights every link between the steps (Timeline).
  const chain = l.index.linkingChain(seqs);
  const first = Math.min(...seqs);
  const last = Math.max(...seqs);
  const chainSeqs = [...chain].filter((q) => q >= first && q <= last).sort((a, b) => a - b);
  const frozen = (size: (typeof SIZES)[number]) => {
    const fv = view(l, size.width, chainFit(l.model, chainSeqs, plotWidthFor(size.width)));
    return { fv, ...draw(l, s, size, fv, { position: vseq, playheadNs: l.model.timeOf(vseq), steps: new Map(steps.map((x) => [x.seq, x.n])), chain }) };
  };

  it("joins every step to the next by highlighted links", () => {
    for (const q of seqs) expect(chain.has(q)).toBe(true);
    // Every message whose delivery is on the chain was sent on it too, so the chain has no gaps.
    for (const q of chain) {
      if (l.d.kind(q) === EventKind.EvDeliver) expect(chain.has(l.d.causeSeq(q)), `delivery ${String(q)}`).toBe(true);
    }
  });

  it.each(SIZES)("labels only its chain, each label clear of the others and of foreign lines, at $name px", (size) => {
    const { r, stats } = frozen(size);
    expectClear(r.texts, size.width, size.height);
    expectOnOwnLanes(l, s, r, "in the freeze-frame");
    // Chips name chain events only.
    for (const t of r.texts) if (t.seq > 0 && l.d.kind(t.seq) === EventKind.EvTransition) expect(chain.has(t.seq), t.text).toBe(true);
    // The chain's messages in view: each is labelled or counted.
    const flights = [...l.model.flightsOf(s.focusTxn)].filter((i) => chain.has(l.model.flightSend[i] ?? 0) && chain.has(l.model.flightEnd[i] ?? 0));
    expect(stats.labels + stats.unlabelled).toBe(flights.length);
    if (size.name === "1366") expect(stats.unlabelled).toBe(0);
    // No message's label lies on another message of the chain.
    const chainPieces = r.arrowPieces.filter((p) => chain.has(p.send));
    for (const t of r.texts) {
      if (t.flight === undefined) continue;
      for (const p of chainPieces) if (p.send !== t.flight) expect(segmentHitsBox(p, t.box), `"${t.text}" on message ${String(p.send)}`).toBe(false);
    }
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
        expect(overlaps(box(p), box(q)), `badges ${String(p.n)} and ${String(q.n)}`).toBe(false);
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
