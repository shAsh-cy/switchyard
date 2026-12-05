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
import { chainFit, defaultFit, onLanes, type ViewFit } from "./fit.ts";
import { boxToSegment, nearestOnBox, overlaps, segmentHitsBox, segmentsCross, type Box } from "./labels.ts";
import { TimelineModel } from "./model.ts";
import { CanvasTimelineRenderer, gutterFor, noteHeightFor, plotWidthFor, type RenderStats, type TimelinePalette, type TimelineViewState } from "./renderer.ts";
import { READABLE_BIN_PX, READABLE_MARKS, TimelineViewport, densestWindow } from "./viewport.ts";

// The bundled stories, laid out the way the recorder opens them, at the
// timeline's size on a 1366 px screen and on a 390 px phone. The layout
// rules (docs/adr/0020) hold in every frame:
//
//  1. No label overlaps another label, a state chip, a step badge, or a glyph
//     (an event, an arrowhead, a cross, a clock), and none lies on an arrow
//     other than its own (for a chip or a timer's label: an arrow that does
//     not start or end at its event).
//  2. A leader line is at most 24 px long and crosses no other arrow; an
//     arrow's label lies within 24 px of the part of its arrow near the sender.
//  3. Along a lane, state chips read left to right in the order of their
//     events in time.
//  4. No event of the payment, no playhead, and no node-down or partition
//     period lies inside an axis break: a break holds idle time only.
//  5. At 1366 px every arrow of a payment of at most 40 events is labelled,
//     and in a freeze-frame every arrow of the causal chain at both sizes.
//  6. A message that crosses a break is one arrow from its send to its
//     delivery, with its label when rule 5 asks for one (in a freeze-frame,
//     the payment's other messages are faint context, unlabelled).
//  7. The ruler keeps at least three labelled ticks, none repeated.
//  8. Step badges keep clear of each other and of the violation's diamond.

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
  delayed: "#0af", violation: "#f0f", highlight: "#ff0", halo: "#000", onHighlight: "#000", playhead: "#fff", partition: "#333", crash: "#311",
  font: "monospace",
};

/** Canvas sizes of the timeline: at 1366 px (beside the story panel) and at 390 px. */
const SIZES = [
  { name: "1366", width: 890, height: 300 },
  { name: "390", width: 338, height: 318 },
] as const;
type Size = (typeof SIZES)[number];
const RULER = 32;
const RIGHT_PAD = 12;
/** A payment with at most this many events has every arrow labelled at 1366 px. */
const SHORT_PAYMENT = 40;
/** The longest leader line, and the farthest a label sits from its arrow. */
const LEADER_MAX = 24;
const BADGE_R = 8;

function load(s: StoryInfo) {
  const b = readFileSync(fileURLToPath(storyUrl(s)));
  const d = new BinaryTraceDecoder(new Uint8Array(b).buffer);
  const index = new TraceIndex(d);
  const model = new TimelineModel(d);
  return { d, index, model, txn: s.focusTxn, events: index.eventsOf(s.focusTxn), lanes: model.lanesFor(s.focusTxn) };
}

type Loaded = ReturnType<typeof load>;

/** A viewport over a fitted view, as the recorder's Timeline builds it. */
interface View {
  readonly vp: TimelineViewport;
  readonly fit: ViewFit;
  /** The view's axis position of a virtual time. */
  readonly u: (t: number) => number;
}

function draw(l: Loaded, s: StoryInfo, size: Size, view: View, over: Partial<TimelineViewState> = {}) {
  const r = new CanvasTimelineRenderer(fakeContext(), null);
  r.setModel(l.model);
  r.resize(size.width, size.height, 1);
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
    allTraffic: false,
    focus: null,
    chain: null,
    steps: null,
    inFlight: true,
    palette,
    ...over,
  };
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

function opening(l: Loaded, size: Size, at = 0): View {
  return view(l, size.width, defaultFit(onLanes(l.model, l.lanes, l.txn), l.events, plotWidthFor(size.width), at));
}

/** The lanes a message touches, in the drawn lane order; the client's lane is -1. */
function touched(l: Loaded, send: number): number[] {
  const laneOf = (n: number) => (n === NodeID.NodeClient ? -1 : l.lanes.findIndex((ln) => ln.nodes.includes(n)));
  return [laneOf(l.d.node(send)), laneOf(l.d.peer(send))];
}

/** The canvas x and y of an event's dot. */
function dot(l: Loaded, v: View, size: Size, seq: number): { x: number; y: number } {
  const lane = l.lanes.findIndex((ln) => ln.nodes.includes(l.d.node(seq)));
  const top = RULER + 18;
  const laneH = (size.height - noteHeightFor(size.width) - top) / l.lanes.length;
  return { x: gutterFor(size.width) + v.vp.x(v.u(l.model.timeOf(seq))), y: top + laneH * (lane + 0.5) };
}

/** Rules 1 to 4, 6, 7 and 8 for one frame; `where` names the frame in failures. */
function expectRules(l: Loaded, size: Size, v: View, r: CanvasTimelineRenderer, view: TimelineViewState, where: string, labelCrosser: (send: number) => boolean): void {
  const texts = r.texts;
  const left = gutterFor(size.width);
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
    for (const b of texts.slice(i + 1)) expect(overlaps(a.box, b.box), `${name} / "${b.text}"`).toBe(false);
    for (const b of r.stepBadges) expect(overlaps(a.box, { x: b.x - BADGE_R + 2, y: b.y - BADGE_R + 2, w: 2 * BADGE_R - 4, h: 2 * BADGE_R - 4 }), `${name} on badge ${String(b.n)}`).toBe(false);
    for (const gl of r.glyphs) expect(overlaps(a.box, gl), `${name} on a glyph at ${gl.x.toFixed(0)},${gl.y.toFixed(0)}`).toBe(false);
    // Not on a foreign arrow.
    const at = a.seq > 0 ? dot(l, v, size, a.seq) : null;
    for (const p of pieces) {
      if (a.flight !== undefined && p.send === a.flight) continue;
      if (at !== null && (near(at, p.x0, p.y0) || near(at, p.x1, p.y1))) continue;
      expect(segmentHitsBox(p, a.box), `${name} on message ${String(p.send)}`).toBe(false);
    }
    // A leader is short and crosses no other arrow.
    if (a.leader !== undefined) {
      const from = nearestOnBox(a.box, a.leader.x, a.leader.y);
      expect(Math.hypot(from.x - a.leader.x, from.y - a.leader.y), `leader of ${name}`).toBeLessThanOrEqual(LEADER_MAX + 0.5);
      const line = { x0: from.x, y0: from.y, x1: a.leader.x, y1: a.leader.y };
      for (const p of pieces) if (p.send !== a.flight) expect(segmentsCross(p, line), `leader of ${name} across message ${String(p.send)}`).toBe(false);
    }
    // A message's label lies in its own lanes, on or beside its own arrow.
    if (a.flight !== undefined) {
      expect(touched(l, a.flight), name).toContain(r.laneAt(a.box.y + a.box.h / 2, l.lanes.length));
      const gap = Math.min(...pieces.filter((p) => p.send === a.flight).map((p) => boxToSegment(a.box, p).length));
      expect(gap, `${name} from its arrow`).toBeLessThanOrEqual(LEADER_MAX + 0.5);
    }
  }
  for (const f of r.faultGlyphs) expect(touched(l, f.send), `glyph of message ${String(f.send)} ${where}`).toContain(r.laneAt(f.y, l.lanes.length));
  // 3. Chips along a lane in time order.
  const chips = texts.filter((t) => t.seq > 0 && l.d.kind(t.seq) === EventKind.EvTransition);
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
  // 4. A break holds idle time only.
  const warp = v.fit.warp;
  for (const q of l.events) expect(warp.breakAt(l.model.timeOf(q)), `event ${String(q)} in a break ${where}`).toBeNull();
  expect(warp.breakAt(view.playheadNs), `the playhead in a break ${where}`).toBeNull();
  const nodes = new Set(l.lanes.flatMap((x) => x.nodes));
  for (const c of [...l.model.crashes.filter((x) => nodes.has(x.node)), ...l.model.partitions.filter((x) => nodes.has(x.node) && nodes.has(x.peer))]) {
    for (const b of warp.breaks) expect(b.to <= l.model.timeOf(c.start) || b.from >= l.model.timeOf(c.end), `a down period in a break ${where}`).toBe(true);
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
    const own = pieces.filter((p) => p.send === send);
    if (own.length === 0) continue;
    expect(own, `message ${String(send)} across a break ${where}`).toHaveLength(1);
    expect(Math.abs((own[0]?.x0 ?? 0) - xs), `message ${String(send)} starts at its send ${where}`).toBeLessThan(2);
    if (labelCrosser(send)) expect(texts.some((t) => t.flight === send), `label of message ${String(send)} across a break ${where}`).toBe(true);
  }
  // 7. At least three ticks, none repeated.
  expect(r.ticksDrawn.length, `ticks ${where}: ${r.ticksDrawn.join(" ")}`).toBeGreaterThanOrEqual(3);
  expect(new Set(r.ticksDrawn).size).toBe(r.ticksDrawn.length);
  // 8. Badges clear of each other and of the violation's diamond.
  const box = (x: { x: number; y: number }): Box => ({ x: x.x - BADGE_R, y: x.y - BADGE_R, w: 2 * BADGE_R, h: 2 * BADGE_R });
  const violations = l.events.filter((q) => l.d.kind(q) === EventKind.EvViolation).map((q) => dot(l, v, size, q));
  r.stepBadges.forEach((p, i) => {
    for (const q of r.stepBadges.slice(i + 1)) expect(overlaps(box(p), box(q)), `badges ${String(p.n)} and ${String(q.n)} ${where}`).toBe(false);
    for (const d of violations) expect(overlaps(box(p), { x: d.x - 9, y: d.y - 9, w: 18, h: 18 }), `badge ${String(p.n)} on the violation ${where}`).toBe(false);
  });
}

/** Every event of the payment is in view or counted by a note at the edge. */
function expectAccounted(l: Loaded, v: View, stats: RenderStats, texts: readonly string[]): void {
  const inView = l.events.filter((q) => v.u(l.model.timeOf(q)) >= v.vp.t0 && v.u(l.model.timeOf(q)) <= v.vp.t1).length;
  expect(stats.before + inView + stats.after).toBe(l.events.length);
  if (stats.after > 0) expect(texts.some((t) => t.startsWith(`${String(stats.after)} more`))).toBe(true);
  // Arrows without room for a label are summarised.
  if (stats.unlabelled > 0) expect(texts.some((t) => /^\+\d+ unlabelled$/.test(t))).toBe(true);
  // Every axis break in view says how much idle time it cuts.
  const breaks = v.fit.warp.breaks.filter((b) => v.u(b.from) >= v.vp.t0 && v.u(b.from) <= v.vp.t1);
  expect(texts.filter((t) => t.endsWith(" idle")).length).toBe(breaks.length);
}

describe.each(STORIES)("the $id story's focus payment", (s) => {
  const l = load(s);

  it.each(SIZES)("opens fitted and accounted for, by the layout rules, at $name px", (size) => {
    const v = opening(l, size);
    const first = v.u(l.model.timeOf(l.events[0] ?? 1));
    expect(first).toBeGreaterThanOrEqual(v.vp.t0);
    expect(first).toBeLessThanOrEqual(v.vp.t1);
    const { r, stats, v: state } = draw(l, s, size, v);
    if (size.name === "1366" && l.events.length > SHORT_PAYMENT) {
      // On a desktop the labelled events of a long payment in view are no denser than a reader can follow;
      // a short one opens whole, every arrow labelled (rule 5).
      const d = l.d;
      const marks = l.events
        .filter((q) => [EventKind.EvSend, EventKind.EvTransition, EventKind.EvViolation].includes(d.kind(q) as never))
        .map((q) => v.u(l.model.timeOf(q)))
        .filter((t) => t >= v.vp.t0 && t <= v.vp.t1);
      expect(densestWindow(marks, READABLE_BIN_PX * v.vp.nsPerPx)).toBeLessThanOrEqual(READABLE_MARKS);
    } else {
      // On a phone the whole payment is in view (D7), as on a desktop for a short one; labels go near the playhead.
      expect(stats.before + stats.after).toBe(0);
    }
    expectRules(l, size, v, r, state, "at the opening", () => size.name === "1366");
    expectAccounted(l, v, stats, r.texts.map((t) => t.text));
  });

  it.each(SIZES)("opens a link to a later event with that event in view at $name px", (size) => {
    for (const at of [l.events[Math.floor(l.events.length * 0.5)] ?? 1, l.events[Math.floor(l.events.length * 0.8)] ?? 1]) {
      const v = opening(l, size, at);
      const t = v.u(l.model.timeOf(at));
      expect(t, `event ${String(at)}`).toBeGreaterThanOrEqual(v.vp.t0);
      expect(t, `event ${String(at)}`).toBeLessThanOrEqual(v.vp.t1);
    }
  });

  it.each(SIZES)("keeps the layout rules at every step of its playback at $name px", (size) => {
    const v = opening(l, size);
    for (const seq of l.events) {
      v.vp.ensureVisible(v.u(l.model.timeOf(seq)));
      const { r, v: state } = draw(l, s, size, v, { position: seq, playheadNs: l.model.timeOf(seq) });
      const where = `at event ${String(seq)}`;
      expectRules(l, size, v, r, state, where, () => false);
      const head = gutterFor(size.width) + v.vp.x(v.u(l.model.timeOf(seq)));
      for (const t of r.texts) {
        // No label sits on the playhead line.
        expect(head <= t.box.x - 1 || head >= t.box.x + t.box.w + 1, `${t.text} ${where}`).toBe(true);
        // A chip names an event inside the window: nothing is pinned to an edge.
        if (t.seq > 0 && l.d.kind(t.seq) === EventKind.EvTransition) {
          const x = v.u(l.model.timeOf(t.seq));
          expect(x, t.text).toBeGreaterThanOrEqual(v.vp.t0);
          expect(x, t.text).toBeLessThanOrEqual(v.vp.t1);
        }
      }
    }
  });

  if (l.events.length <= SHORT_PAYMENT) {
    it("labels every arrow of a short payment at 1366 px", () => {
      const size = SIZES[0];
      const v = opening(l, size);
      // Nothing of the payment is left outside the opening view.
      const { stats } = draw(l, s, size, v);
      expect(stats.before + stats.after).toBe(0);
      expect(stats.unlabelled).toBe(0);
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
    expect(texts.some((t) => / ×\d+/.test(t))).toBe(true);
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
  const frozen = (size: Size) => {
    const fv = view(l, size.width, chainFit(onLanes(l.model, l.lanes, l.txn), chainSeqs, plotWidthFor(size.width), l.events));
    return { fv, ...draw(l, s, size, fv, { position: vseq, playheadNs: l.model.timeOf(vseq), steps: new Map(steps.map((x) => [x.seq, x.n])), chain }) };
  };

  it("joins every step to the next by highlighted links", () => {
    for (const q of seqs) expect(chain.has(q)).toBe(true);
    // Every message whose delivery is on the chain was sent on it too, so the chain has no gaps.
    for (const q of chain) {
      if (l.d.kind(q) === EventKind.EvDeliver) expect(chain.has(l.d.causeSeq(q)), `delivery ${String(q)}`).toBe(true);
    }
  });

  it.each(SIZES)("labels every arrow of its chain, and only its chain, by the layout rules, at $name px", (size) => {
    const { fv, r, stats, v: st } = frozen(size);
    expectRules(l, size, fv, r, st, "in the freeze-frame", (send) => chain.has(send));
    // Chips name chain events only.
    for (const t of r.texts) if (t.seq > 0 && l.d.kind(t.seq) === EventKind.EvTransition) expect(chain.has(t.seq), t.text).toBe(true);
    // Every message of the chain is labelled.
    const flights = [...l.model.flightsOf(s.focusTxn)].filter((i) => chain.has(l.model.flightSend[i] ?? 0) && chain.has(l.model.flightEnd[i] ?? 0));
    expect(stats.labels).toBe(flights.length);
    expect(stats.unlabelled).toBe(0);
  });

  it("draws the late Credit as one arrow from its send to its delivery, named with its delay", () => {
    const { r } = frozen(SIZES[0]);
    const late = r.texts.find((t) => t.flight !== undefined && /^Credit.*delayed \d/.test(t.text));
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
