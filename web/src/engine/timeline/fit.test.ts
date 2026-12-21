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
import { onLanes, paymentFit, playheadFit, shows, wholeFit, type ViewFit } from "./fit.ts";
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
  return { model, source, events, steps };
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

  it("keeps the plain fit for a playhead close before the payment, where the axis runs at the fitted scale", () => {
    // The opening of the clean story: the playhead at 0 s, the payment's first event 0.04 s later.
    const fit = wholeFit(clean.source, clean.events, DESKTOP, 0);
    if (fit === null) throw new Error("no fit");
    expect(fit.widened).toBeUndefined();
    expect(shows(fit, 0)).toBe(true);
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
