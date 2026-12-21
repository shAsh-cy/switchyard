import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { Duration } from "../../gen/constants.ts";
import { STORIES, storyUrl, type StoryId } from "../../fixtures/catalog.ts";
import { CheckpointIndex } from "../state/checkpoints.ts";
import { PaymentModels } from "../payment/models.ts";
import { RunTraffic } from "../payment/traffic.ts";
import { TraceIndex } from "../state/traceIndex.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import { isQuiet, onLanes, paymentFit, playheadFit, shows, wholeFit, type ViewFit } from "./fit.ts";
import { CANVAS_SIZES } from "./canvasSizes.ts";
import { plotWidthFor } from "./renderer.ts";
import { TimelineModel } from "./model.ts";
import { TimeWarp } from "./warp.ts";
import { FIT_PAD, fittedWindow } from "./viewport.ts";

/** A bundled story's focus payment as the train graph fits it. */
function story(id: StoryId) {
  const s = STORIES.find((x) => x.id === id);
  if (s === undefined) throw new Error(`no story ${id}`);
  const d = new BinaryTraceDecoder(new Uint8Array(readFileSync(fileURLToPath(storyUrl(s)))).buffer);
  const index = new TraceIndex(d);
  const model = new TimelineModel(d);
  const payment = new PaymentModels({ decoder: d, index, model, checkpoints: new CheckpointIndex(d) }).of(s.focusTxn);
  const source = onLanes(model, model.lanesFor(s.focusTxn), s.focusTxn, new RunTraffic(model, payment));
  const events = index.eventsOf(s.focusTxn);
  const steps = (payment?.captions ?? []).map((c) => c.seq);
  return { model, source, events, steps, decoder: d };
}

/** Where virtual time t falls in the window a fit opens, as a share of its width (0 the left edge, 1 the right). */
function at(fit: ViewFit, t: number): number {
  const w = fittedWindow(fit.from, fit.to);
  return (fit.warp.u(t) - w.t0) / (w.t1 - w.t0);
}

const MS = Duration.Millisecond;
const DESKTOP = 836;
const PHONE = 270;

describe("a payment's fit and the playhead", () => {
  const clean = story("clean");
  const first = clean.model.timeOf(clean.events[0] ?? 0);
  const last = clean.model.timeOf(clean.events.at(-1) ?? 0);

  it("fits the payment alone while the playhead is among its events, from the left edge of the plot", () => {
    const mid = clean.model.timeOf(clean.events[10] ?? 0);
    const fit = wholeFit(clean.source, clean.events, DESKTOP, mid);
    if (fit === null) throw new Error("no fit");
    expect(fit.widened).toBeUndefined();
    expect(shows(fit, mid)).toBe(true);
    // Nothing but the margins left of the payment's first event.
    expect(at(fit, first)).toBeGreaterThanOrEqual(0);
    expect(at(fit, first)).toBeLessThan(FIT_PAD + 0.03);
  });

  it("takes in a playhead close before the payment on the axis's fitted extent, where the ruler reads its time", () => {
    // The opening of the clean story: the playhead at 0 s, the payment's first event 0.04 s later. Before the fitted
    // extent the axis runs at real time, so the playhead's line stood just left of the first event, among ticks of
    // 0.045 s and on, labelled 0.000 s.
    const fit = wholeFit(clean.source, clean.events, DESKTOP, 0);
    if (fit === null) throw new Error("no fit");
    expect(fit.widened).toBe(true);
    expect(shows(fit, 0)).toBe(true);
    expect(fit.warp.extent?.from).toBeLessThanOrEqual(0);
    expect(fit.warp.breakAt(0)).toBeNull();
    // A playhead among the payment's events keeps the payment's own fit.
    expect(wholeFit(clean.source, clean.events, DESKTOP, first)?.widened).toBeUndefined();
  });

  it("takes in a playhead after the payment's last event, with the idle time between in a break", () => {
    // The run's last event, the story's last step: the PSP ignores its stale client deadline, a second after the
    // payment's last event.
    const end = clean.model.timeAt(clean.model.length - 1);
    expect(end).toBeGreaterThan(last);
    const plain = wholeFit(clean.source, clean.events, DESKTOP);
    if (plain === null) throw new Error("no fit");
    expect(shows(plain, end)).toBe(false);
    const fit = wholeFit(clean.source, clean.events, DESKTOP, end);
    if (fit === null) throw new Error("no fit");
    expect(fit.widened).toBe(true);
    expect(shows(fit, end)).toBe(true);
    expect(fit.warp.breakAt(end)).toBeNull();
    // The timers after the payment's last message and the idle time up to the playhead are one break.
    expect(fit.warp.breaks.some((b) => b.from < last && b.to > last && b.to <= end)).toBe(true);
    // The payment still opens at the left edge.
    expect(at(fit, first)).toBeLessThan(FIT_PAD + 0.03);
  });

  it("takes in a playhead long before the payment, which then starts just after a break", () => {
    const bug = story("bug");
    const start = bug.model.timeOf(bug.events[0] ?? 0);
    for (const plot of [DESKTOP, PHONE]) {
      const fit = paymentFit(bug.source, bug.events, plot, 0);
      if (fit === null) throw new Error("no fit");
      expect(fit.widened).toBe(true);
      expect(shows(fit, 0)).toBe(true);
      expect(fit.warp.breaks[0]?.from).toBeLessThan(start);
      // The playhead and a break, then the payment: the left of the plot is not left empty.
      expect(at(fit, start)).toBeLessThan(0.15);
      expect(fit.window?.first ?? bug.events[0]).toBe(bug.events[0]);
    }
  });

  it("keeps every playhead of every story step in view, on a desktop and on a phone", () => {
    for (const id of ["clean", "timeout", "already-credited", "recovery", "bug"] as const) {
      const s = story(id);
      for (const plot of [DESKTOP, PHONE]) {
        for (const seq of [0, ...s.steps]) {
          const t = s.model.timeAt(seq);
          const fit = paymentFit(s.source, s.events, plot, t);
          if (fit === null) throw new Error("no fit");
          expect(shows(fit, t), `${id} at ${String(plot)} px, event ${String(seq)}`).toBe(true);
        }
      }
    }
  });
});

describe("a busy payment's window fills the plot from the left", () => {
  /**
   * Where the window opened at `seq` has its first event other than a timer, or the playhead if that comes first, as a
   * share of the plot: near 0 when the window's events fill it from the left edge.
   */
  function leftmost(s: ReturnType<typeof story>, plot: number, seq: number): number {
    const t = s.model.timeAt(seq);
    const fit = paymentFit(s.source, s.events, plot, t);
    if (fit === null) throw new Error("no fit");
    const w = fittedWindow(fit.from, fit.to);
    const shown = s.events.filter((e) => !isQuiet(s.decoder.kind(e)) && fit.warp.u(s.model.timeOf(e)) >= w.t0 && fit.warp.u(s.model.timeOf(e)) <= w.t1);
    return Math.min(at(fit, t), ...shown.map((e) => at(fit, s.model.timeOf(e))));
  }

  it("takes in the burst before a stale deadline ignored a few milliseconds before the window's events", () => {
    // The caught bug at the bank's CancelReply (event 249), on the train graph of a 1920 px screen: the switch's stale
    // reserve deadline at 2.3724 s, then 5 ms idle to the credit deadline; the plot was empty left of 2.3777 s.
    const bug = story("bug");
    for (const width of [890, 944, 964]) {
      const fit = paymentFit(bug.source, bug.events, plotWidthFor(width), bug.model.timeAt(249));
      if (fit === null) throw new Error("no fit");
      expect(leftmost(bug, plotWidthFor(width), 249), `${String(width)} px`).toBeLessThan(0.1);
      expect(fit.warp.breaks.length, `${String(width)} px`).toBeGreaterThan(0);
      expect(shows(fit, bug.model.timeAt(249))).toBe(true);
    }
  });

  it("takes in the burst before a window of one instant, the violation's or a payment's last timer", () => {
    for (const [id, seq] of [["bug", 272], ["timeout", 99]] as const) {
      const s = story(id);
      expect(leftmost(s, plotWidthFor(944), seq), id).toBeLessThan(0.1);
    }
  });

  it("is not empty on the left at any step of the five stories", () => {
    // The one exception keeps the step where a step opened inside a payment reads best (stories.layout.test.ts,
    // STEP_PLACEMENT_MISSES): the reply-lost payment's credit deadline, 1.6 ms after a stale reserve deadline, at 1366 px.
    const kept = new Set(["already-credited 890 71", "already-credited 890 72", "already-credited 890 73"]);
    for (const id of ["clean", "timeout", "already-credited", "recovery", "bug"] as const) {
      const s = story(id);
      for (const width of [...new Set([...CANVAS_SIZES.map((c) => c.width), 944, 1100])]) {
        for (const seq of [0, ...s.steps]) {
          if (kept.has(`${id} ${String(width)} ${String(seq)}`)) continue;
          expect(leftmost(s, plotWidthFor(width), seq), `${id} at ${String(width)} px, event ${String(seq)}`).toBeLessThan(0.2);
        }
      }
    }
  });
});

describe("playheadFit", () => {
  /** A fit of a linear axis from `from` to `to` milliseconds. */
  const fit = (from: number, to: number): ViewFit => ({ warp: TimeWarp.IDENTITY, from: from * MS, to: to * MS });

  it("keeps the payment's own fit when it shows the playhead, or without a playhead", () => {
    const calls: (number | undefined)[] = [];
    const own = fit(100, 200);
    const make = (head: number | undefined) => {
      calls.push(head);
      return head === undefined ? own : fit(100, 400);
    };
    expect(playheadFit(make, 150 * MS)).toBe(own);
    expect(playheadFit(make, undefined)).toBe(own);
    expect(calls).toEqual([undefined, undefined]);
  });

  it("fits again out to a playhead the own fit does not show", () => {
    const made = playheadFit((head) => (head === undefined ? fit(100, 200) : fit(100, head / MS)), 400 * MS);
    expect(made).toEqual(fit(100, 400));
  });

  it("gives null for a payment with nothing to fit", () => {
    expect(playheadFit(() => null, 5)).toBeNull();
  });
});

describe("fittedWindow", () => {
  it("is the range with FIT_PAD of the plot on each side", () => {
    const w = fittedWindow(0, 880 * MS);
    const span = w.t1 - w.t0;
    expect(span).toBeCloseTo((880 * MS) / (1 - 2 * FIT_PAD));
    expect(w.t0).toBeCloseTo(-span * FIT_PAD);
  });

  it("gives an instant the narrowest fitted span", () => {
    const w = fittedWindow(5_000_000, 5_000_000);
    expect(w.t1 - w.t0).toBeGreaterThan(0);
    expect((w.t0 + w.t1) / 2).toBe(5_000_000);
  });
});
