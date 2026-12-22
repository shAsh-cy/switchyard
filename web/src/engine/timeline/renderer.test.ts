import { describe, expect, it } from "vitest";
import { EventKind, FlagReordered, MsgKind } from "../../gen/constants.ts";
import { SYNTHETIC_PARAMS, benchmarkTrace, m05Story, timeoutStory } from "../fixtures/stories.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import { RunTraffic } from "../payment/traffic.ts";
import { TraceIndex } from "../state/traceIndex.ts";
import { overlaps } from "../geometry.ts";
import { FlightStatus, TimelineModel, graphLabel } from "./model.ts";
import { CanvasTimelineRenderer, plotWidthFor, type TimelinePalette, type TimelineViewState } from "./renderer.ts";
import { TimelineViewport } from "./viewport.ts";

/** A 2D context that records call counts and the text it was asked to draw, and draws nothing. */
function fakeContext(): { ctx: CanvasRenderingContext2D; calls: Map<string, number>; text: string[] } {
  const calls = new Map<string, number>();
  const text: string[] = [];
  const props: Record<string, unknown> = {};
  const ctx = new Proxy(props, {
    get(target, key) {
      if (typeof key !== "string") return undefined;
      if (key in target) return target[key];
      if (key === "canvas") return undefined;
      return (...args: unknown[]) => {
        calls.set(key, (calls.get(key) ?? 0) + 1);
        if (key === "fillText" && typeof args[0] === "string") text.push(args[0]);
      };
    },
    set(target, key, value) {
      if (typeof key === "string") target[key] = value;
      return true;
    },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls, text };
}

const palette: TimelinePalette = {
  bg: "#000", laneBg: "#111", laneBgAlt: "#121", grid: "#222", text: "#fff", textDim: "#aaa",
  lanes: ["#a00", "#0a0", "#00a", "#aa0"], delivered: "#fff", dropped: "#f00", duplicate: "#fa0",
  delayed: "#0af", violation: "#f0f", highlight: "#ff0", halo: "#000", onHighlight: "#000", playhead: "#fff", partition: "#333", crash: "#311",
  plate: "#141414", track: "#2a2a2a",
  aspects: { clear: "#0f0", caution: "#fb0", danger: "#f44", reversed: "#48f", dark: "#555" },
  font: "monospace",
};

const m05 = SYNTHETIC_PARAMS.m05;

describe("TimelineModel", () => {
  const model = new TimelineModel(new BinaryTraceDecoder(m05Story(m05)));

  it("names every lane the graph draws in its accessible name, the client's first", () => {
    const label = graphLabel(1n, model.lanesFor(1n), 12);
    expect(label).toBe("Train graph of payment 1 over virtual time, with lanes client (payer app), psp (payer PSP), switch, bank1 (payer bank), bank2 (payee bank). Playhead at event 12.");
    expect(graphLabel(null, model.lanesFor(null), 0)).toMatch(/^Train graph of every payment over virtual time, with lanes client \(payer app\), psp/);
  });

  it("pairs every delivery and drop with its send", () => {
    const d = model.decoder;
    for (let i = 0; i < model.flightCount; i++) {
      const send = model.flightSend[i] ?? 0;
      const end = model.flightEnd[i] ?? 0;
      expect(d.kind(send)).toBe(10);
      if (end <= d.length) expect(d.causeSeq(end)).toBe(send);
    }
    const statuses = new Set(model.flightStatus);
    expect(statuses.has(FlightStatus.Dropped)).toBe(true);
    expect(statuses.has(FlightStatus.Delayed)).toBe(true);
  });

  it("finds the crash band and the payment's lanes", () => {
    expect(model.crashes).toHaveLength(1);
    expect(model.lanesFor(1n).map((l) => `${l.label}:${l.role}`)).toEqual([
      "psp:payer PSP",
      "switch:",
      "bank1:payer bank",
      "bank2:payee bank",
    ]);
    // A payment the other way keeps the banks in their places and swaps their roles.
    expect(model.lanesFor(2n).map((l) => `${l.label}:${l.role}`)).toEqual(["psp:payer PSP", "switch:", "bank1:payee bank", "bank2:payer bank"]);

  });

  it("returns long flights that span the whole window", () => {
    const seen: number[] = [];
    model.forEachFlight(80, 86, (i) => seen.push(i));
    const late = seen.some((i) => (model.flightEnd[i] ?? 0) - (model.flightSend[i] ?? 0) > 30);
    expect(late).toBe(true);
  });

  it("maps times to seqs by binary search", () => {
    const d = model.decoder;
    for (const s of [1, 20, 57, model.length]) {
      const t = d.timeNs(s);
      expect(model.timeOf(s)).toBe(t);
      expect(model.timeOf(model.firstAtOrAfter(t))).toBe(t);
      expect(model.timeOf(model.lastAtOrBefore(t))).toBe(t);
      expect(model.firstAtOrAfter(t)).toBeLessThanOrEqual(s);
      expect(model.lastAtOrBefore(t)).toBeGreaterThanOrEqual(s);
    }
    expect(model.firstAtOrAfter(model.endNs + 1)).toBe(model.length + 1);
    expect(model.lastAtOrBefore(model.startNs - 1)).toBe(0);
  });

  it("puts the playhead at its event's own time, with or without a selected payment", () => {
    const index = new TraceIndex(model.decoder);
    const steps = index.eventsOf(1n);
    const a = steps[3] ?? 0;
    const b = steps[4] ?? 0;
    expect(model.timeAt(a)).toBe(model.timeOf(a));
    // An event of another payment between two of this one's: its own time, not a time between theirs.
    for (let s = a; s <= b; s++) expect(model.timeAt(s)).toBe(model.timeOf(s));
    expect(model.timeAt(a + 0.5)).toBe(model.timeOf(a));
    expect(model.timeAt(0)).toBe(model.startNs);
  });

  it("lists exactly the flights of one payment", () => {
    const d = model.decoder;
    const mine = new Set(model.flightsOf(1n));
    expect(mine.size).toBeGreaterThan(5);
    for (let i = 0; i < model.flightCount; i++) {
      expect(mine.has(i)).toBe(d.txn(model.flightSend[i] ?? 1) === 1n);
    }
    expect(model.flightsOf(404n)).toHaveLength(0);
  });

  it("numbers each flight's payment, so views compare numbers rather than txns", () => {
    const d = model.decoder;
    const one = model.paymentNumber(1n);
    expect(one).toBeGreaterThanOrEqual(0);
    expect(model.paymentNumber(404n)).toBe(-1);
    for (let i = 0; i < model.flightCount; i++) {
      const t = d.txn(model.flightSend[i] ?? 1);
      expect(model.paymentOf(i)).toBe(t === 0n ? -1 : model.paymentNumber(t));
      expect(model.paymentOf(i)).toBeLessThan(model.paymentCount);
    }
  });
});

describe("CanvasTimelineRenderer", () => {
  const model = new TimelineModel(new BinaryTraceDecoder(m05Story(m05)));
  const index = new TraceIndex(model.decoder);
  const events = index.eventsOf(1n);
  const WIDTH = 1200;
  const viewport = (from: number, to: number, width = WIDTH) => {
    const vp = new TimelineViewport(model.startNs, model.endNs);
    vp.setWidth(plotWidthFor(width));
    vp.fit(from, to);
    return vp;
  };
  const fitted = viewport(model.timeOf(events[0] ?? 1), model.timeOf(events.at(-1) ?? 1));
  const traffic = new RunTraffic(model, null);
  const view = (over: Partial<TimelineViewState> = {}): TimelineViewState => ({
    position: model.length,
    playheadNs: model.endNs,
    t0: fitted.t0,
    nsPerPx: fitted.nsPerPx,
    lanes: model.lanesFor(1n),
    selectedTxn: 1n,
    paymentEvents: events,
    allTraffic: false,
    focus: null,
    chain: null,
    steps: null,
    inFlight: true,
    traffic,
    palette,
    ...over,
  });
  const renderer = (width = WIDTH, height = 360) => {
    const f = fakeContext();
    const r = new CanvasTimelineRenderer(f.ctx);
    r.setModel(model);
    r.resize(width, height, 1);
    return { r, ...f };
  };

  it("draws no two texts over each other, and counts each label left out in a hidden-labels note, at any zoom", () => {
    // From the whole payment squeezed into a narrow plot to a close view of its first burst, with all traffic or not.
    for (const width of [520, 900, 1440]) {
      const r = renderer(width, 300).r;
      for (const k of [1, 0.5, 0.2, 0.05]) {
        const first = model.timeOf(events[0] ?? 1);
        const vp = viewport(first, first + (model.timeOf(events.at(-1) ?? 1) - first) * k, width);
        for (const allTraffic of [false, true]) {
          const stats = r.render(view({ t0: vp.t0, nsPerPx: vp.nsPerPx, allTraffic, lanes: allTraffic ? model.lanesWithOthers(1n) : model.lanesFor(1n) }));
          const texts = r.texts;
          texts.forEach((a, i) => {
            for (const b of texts.slice(i + 1)) expect(overlaps(a.box, b.box), `"${a.text}" and "${b.text}" at ${String(width)} px, ${String(k)}`).toBe(false);
          });
          if (stats.unlabelled > 0) expect(texts.some((t) => /^\d+ (labels? hidden, zoom in|hidden)$/.test(t.text))).toBe(true);
        }
      }
    }
  });

  it("calls a held message that a later one overtook reordered, and every other held one delayed", () => {
    const base = new BinaryTraceDecoder(m05Story(m05));
    const held = model.flightEnd[model.flightStatus.indexOf(FlightStatus.Delayed)] ?? 0;
    // The same trace with the held message's delivery marked reordered as well.
    const d = new Proxy(base, {
      get(target, key) {
        if (key === "flags") return (s: number) => (s === held ? target.flags(s) | FlagReordered : target.flags(s));
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
    const tm = new TimelineModel(d);
    const flight = tm.flightEnd.indexOf(held);
    expect(tm.flightStatus[flight]).toBe(FlightStatus.Delayed);
    expect(tm.isReordered(flight)).toBe(true);
    expect(model.isReordered(flight)).toBe(false);
    const f = fakeContext();
    const r = new CanvasTimelineRenderer(f.ctx);
    r.setModel(tm);
    r.resize(WIDTH, 360, 1);
    r.render(view({ traffic: new RunTraffic(tm, null) }));
    expect(f.text.some((t) => t.includes("reordered"))).toBe(true);
    expect(f.text.some((t) => t.includes("delayed"))).toBe(false);
  });

  it("draws a frame of the same scene from its layer, laying nothing out and reusing its objects", () => {
    const main = fakeContext();
    const layer = fakeContext();
    (layer.ctx as { canvas: unknown }).canvas = { width: 0, height: 0 };
    const r = new CanvasTimelineRenderer(main.ctx, layer.ctx);
    r.setModel(model);
    r.resize(WIDTH, 360, 1);
    // A message of the payment that takes more than one event to arrive, with the playhead on its send.
    const flight = Array.from(model.flightsOf(1n)).find((i) => (model.flightEnd[i] ?? 0) - (model.flightSend[i] ?? 0) >= 2 && (model.flightEnd[i] ?? 0) <= model.length);
    if (flight === undefined) throw new Error("no long flight");
    const send = model.flightSend[flight] ?? 0;
    const end = model.flightEnd[flight] ?? 0;
    // One view object, filled again for each frame, as the recorder's view does.
    const v: { -readonly [K in keyof TimelineViewState]: TimelineViewState[K] } = { ...view({ position: send, playheadNs: model.timeAt(send), moving: send }) };
    const stats = r.render(v);
    expect(r.flying).toBeGreaterThan(0);
    const dot = r.inFlightDots.find((d) => d.send === send);
    if (dot === undefined) throw new Error("no dot");
    const x0 = dot.x;
    const count = (calls: Map<string, number>) => [...calls.values()].reduce((a, b) => a + b, 0);
    const layerCalls = count(layer.calls);
    const texts = main.text.length;
    const measured = main.calls.get("measureText") ?? 0;
    const copies = main.calls.get("drawImage") ?? 0;
    const frames = 40;
    let last = x0;
    for (let k = 1; k <= frames; k++) {
      v.moving = send + ((end - send) * k) / (frames + 1);
      expect(r.render(v)).toBe(stats);
      const now = r.inFlightDots.find((d) => d.send === send);
      // The same dot object, moved along the arrow towards the delivery.
      if (now !== undefined) {
        expect(now).toBe(dot);
        expect(now.x).toBeGreaterThanOrEqual(last);
        last = now.x;
      }
    }
    expect(last).toBeGreaterThan(x0);
    // Nothing drawn on the layer, no text drawn or measured: each frame is one copy and the dots.
    expect(count(layer.calls)).toBe(layerCalls);
    expect(main.text.length).toBe(texts);
    expect(main.calls.get("measureText") ?? 0).toBe(measured);
    expect(main.calls.get("drawImage") ?? 0).toBe(copies + frames);
    // A new event is a new scene.
    v.position = send + 1;
    v.playheadNs = model.timeAt(send + 1);
    expect(r.render(v)).not.toBe(stats);
    expect(count(layer.calls)).toBeGreaterThan(layerCalls);
  });

  it("in focus mode draws only the selected payment's flights", () => {
    const { r } = renderer();
    const focus = r.render(view());
    const flights = model.flightsOf(1n).length;
    // Every one of the payment's messages is drawn, or folded into its burst of identical retries.
    expect(focus.flights + r.foldedRetries).toBe(flights);
    const all = r.render(view({ allTraffic: true }));
    expect(all.flights + r.foldedRetries).toBe(flights);
    expect(all.events).toBeGreaterThan(focus.events);
  });

  it("with all traffic counts the other payments' messages behind the selected one", () => {
    const { r } = renderer();
    r.render(view());
    expect(r.texts.some((t) => / other payments?$/.test(t.text))).toBe(false);
    r.render(view({ allTraffic: true }));
    const others = [...model.flightsOf(2n), ...model.flightsOf(3n)].length;
    expect(others).toBeGreaterThan(0);
    expect(r.texts.map((t) => t.text)).toEqual(expect.arrayContaining([expect.stringMatching(/^\d+ faint messages? of (\d+ other payments?|other traffic)$/)]));
  });

  // The synthetic payment runs its first hops within 4 ms and its deadline 2 s later.
  const start = model.timeOf(events[0] ?? 1);
  const early = viewport(start, start + 4_000_000);
  const deadline = model.timeOf(events.find((s) => model.decoder.kind(s) === EventKind.EvTimer && model.decoder.result(s) === 3) ?? 1);
  const late = (width: number) => viewport(deadline, deadline + 2_000_000, width);

  it("labels arrows with their message names and outcomes, without overlaps", () => {
    const { r, text } = renderer();
    const stats = r.render(view({ t0: early.t0, nsPerPx: early.nsPerPx }));
    expect(stats.labels).toBeGreaterThanOrEqual(4);
    expect(stats.unlabelled).toBe(0);
    expect(text).toContain("Pay");
    expect(text.some((t) => t.startsWith("ReserveReply RESERVED") || t === "ReserveReply")).toBe(true);
    r.render(view());
    expect(text.some((t) => t.startsWith("Credit") && t.endsWith("(lost)"))).toBe(true);
    expect(text.some((t) => t.endsWith("(delayed)"))).toBe(true);
    const boxes = r.texts.map((t) => t.box);
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i];
        const b = boxes[j];
        if (a !== undefined && b !== undefined) expect(overlaps(a, b), `${r.texts[i]?.text} / ${r.texts[j]?.text}`).toBe(false);
      }
    }
  });

  it("draws state chips whole, inside the plot, even at its edges", () => {
    // (A phone's canvas labels the narrated step alone: stories.layout.test.ts checks it.)
    for (const width of [1200]) {
      const vp = late(width);
      const { r } = renderer(width, 300);
      r.render(view({ t0: vp.t0, nsPerPx: vp.nsPerPx }));
      const chips = r.texts.filter((t) => t.seq > 0);
      const wanted = ["CREDIT_UNCERTAIN", "REVERSAL_PENDING", "DEBIT_VOIDED", "REVERSED"];
      // The Credit that arrives from before this window starts at its sender's lane at the left edge and passes
      // the switch's lane, so of two chips close together there one may have no room clear of it: it is counted in a
      // hidden-labels note that names it, never dropped unseen. On this 300 px high canvas the client's lane is as
      // high as the others, which leaves each node's lane too low for a chip above or
      // below its dot.
      const shown = wanted.filter((w) => chips.some((c) => c.text === w));
      expect(shown.length, String(width)).toBeGreaterThanOrEqual(wanted.length - 1);
      const named = r.unlabelledNotes.flatMap((n) => n.names);
      for (const w of wanted) if (!shown.includes(w)) expect(named, `${w} at ${String(width)}`).toContain(w);

      // A timer's label with no room beside its clock clear of every arrow is counted in a hidden-labels note instead.
      // The delayed Credit that leaves this window runs to its target lane at the edge, across the clock's lane, so
      // at either width the deadline's label may have no such room.
      if (!chips.some((c) => c.text === "credit deadline")) expect(r.texts.some((t) => /^\d+ labels? hidden, zoom in$/.test(t.text)), String(width)).toBe(true);
      for (const c of chips) {
        expect(c.box.x).toBeGreaterThanOrEqual(0);
        expect(c.box.x + c.box.w).toBeLessThanOrEqual(width);
      }
    }
    // The last transition sits at the right edge of a window that ends on it.
    const last = events.filter((s) => model.decoder.kind(s) === EventKind.EvTransition).at(-1) ?? 1;
    const { r } = renderer();
    r.render(view({ t0: model.timeOf(last) - 1000 * fitted.nsPerPx }));
    for (const c of r.texts) expect(c.box.x + c.box.w).toBeLessThanOrEqual(WIDTH);
  });

  it("labels the playhead and never draws a tick label over it", () => {
    const { r, text } = renderer();
    const mid = events[Math.floor(events.length / 2)] ?? 1;
    r.render(view({ position: mid, playheadNs: model.timeOf(mid) }));
    // The ruler names its unit once; its ticks are distinct bare numbers, on a row below the playhead's time.
    const unit = text.find((t) => /^time \((s|ms|us|ns)\)$/.test(t));
    expect(unit).toBeDefined();
    const ticks = r.ticksDrawn;
    expect(new Set(ticks).size).toBe(ticks.length);
    expect(ticks.length).toBeGreaterThan(2);
    for (const t of ticks) expect(t).toMatch(/^\d+(\.\d+)?$/);
    const head = text.filter((t) => /^\d+(\.\d+)? (s|ms|us|ns)$/.test(t));
    expect(head).toHaveLength(1);
    expect(head[0]?.endsWith(` ${unit?.slice(6, -1) ?? ""}`)).toBe(true);
  });

  it("hit-tests the event under a point, and a click on a chip picks its transition", () => {
    const { r } = renderer();
    const v = view();
    r.render(v);
    const chip = r.texts.find((t) => t.seq > 0);
    if (chip === undefined) throw new Error("no chip");
    expect(r.hitTest(chip.box.x + chip.box.w / 2, chip.box.y + chip.box.h / 2, v)).toBe(chip.seq);
    const violation = index.violations[0] ?? 0;
    const laneH = (360 - 26 - 6) / 4;
    let found: number | null = null;
    for (let x = 116; x < WIDTH && found !== violation; x += 1) {
      found = r.hitTest(x, 26 + laneH * 3.5, v);
    }
    expect(found).toBe(violation);
  });

  it("numbers the steps of a freeze-frame on the timeline", () => {
    const { r, text } = renderer();
    const violation = index.violations[0] ?? 0;
    r.render(view({ steps: new Map([[violation, 1]]), chain: new Set(index.causalChain(violation)) }));
    expect(text).toContain("1");
  });

  it("draws every step badge of a fitted freeze-frame, on its lane, clear of other badges and labels", () => {
    const violation = index.violations[0] ?? 0;
    const chain = index.causalChain(violation);
    const steps = new Map(chain.slice(-7).map((s, i) => [s, i + 1]));
    const seqs = [...steps.keys()];
    const vp = viewport(model.timeOf(Math.min(...seqs)), model.timeOf(Math.max(...seqs)));
    const { r } = renderer();
    r.render(view({ t0: vp.t0, nsPerPx: vp.nsPerPx, position: violation, playheadNs: model.timeOf(violation), steps, chain: new Set(chain) }));
    const badges = r.stepBadges;
    expect(badges.map((b) => b.n).sort((a, b) => a - b)).toEqual([...steps.values()].sort((a, b) => a - b));
    const box = (b: { x: number; y: number }) => ({ x: b.x - 6, y: b.y - 6, w: 12, h: 12 });
    for (let i = 0; i < badges.length; i++) {
      const a = badges[i];
      if (a === undefined) continue;
      for (const b of badges.slice(i + 1)) expect(overlaps(box(a), box(b)), `badges ${a.n} and ${b.n}`).toBe(false);
      for (const t of r.texts) expect(overlaps(box(a), t.box), `badge ${a.n} and ${t.text}`).toBe(false);
    }
  });

  it("keeps the violation's label off its own red line", () => {
    const violation = index.violations[0] ?? 0;
    const { r } = renderer();
    r.render(view({ position: violation, playheadNs: model.timeOf(violation) }));
    const label = r.texts.find((t) => t.seq === violation);
    if (label === undefined) throw new Error("no violation label");
    const x = 116 + (model.timeOf(violation) - fitted.t0) / fitted.nsPerPx;
    expect(x < label.box.x || x > label.box.x + label.box.w).toBe(true);
  });

  it("names where a lost message was going", () => {
    const { r, text } = renderer();
    r.render(view());
    expect(text.some((t) => /^Credit to bank\d \(lost\)$/.test(t))).toBe(true);
  });

  it("says where an arrow that enters from the left edge came from", () => {
    // The payment's longest message, with the window starting halfway along it.
    let longest = -1;
    let span = 0;
    for (const i of model.flightsOf(1n)) {
      const end = model.flightEnd[i] ?? 0;
      if (end > model.length) continue;
      const d = model.timeOf(end) - model.timeOf(model.flightSend[i] ?? 0);
      if (d > span) {
        span = d;
        longest = i;
      }
    }
    const send = model.flightSend[longest] ?? 1;
    const from = model.timeOf(send) + span / 2;
    const vp = viewport(from, from + span);
    const { r, text } = renderer();
    r.render(view({ t0: vp.t0, nsPerPx: vp.nsPerPx }));
    // The note names the message, where it came from, and when: "Credit from switch, 1.930 s".
    expect(text.some((t) => /^[A-Z][A-Za-z]+ from [a-z0-9]+, [\d.]+ \S*s$/.test(t)), text.join(" | ")).toBe(true);
  });


  it("labels the crash band quietly with the node's name and how long it was down", () => {
    const crash = model.crashes[0];
    if (crash === undefined) throw new Error("no crash");
    const vp = viewport(model.timeOf(crash.start), model.timeOf(crash.end));
    const { r, text } = renderer();
    r.render(view({ t0: vp.t0, nsPerPx: vp.nsPerPx }));
    expect(text.some((t) => /^bank1 down for \d+(\.\d+)? (s|ms)$/.test(t))).toBe(true);
  });

  it("labels a partition between two lanes of the payment", () => {
    const tm = new TimelineModel(new BinaryTraceDecoder(timeoutStory(SYNTHETIC_PARAMS.timeout)));
    const p = tm.partitions[0];
    if (p === undefined) throw new Error("no partition");
    const vp = new TimelineViewport(tm.startNs, tm.endNs);
    vp.setWidth(plotWidthFor(WIDTH));
    vp.fit(tm.timeOf(p.start), tm.timeOf(p.end));
    const f = fakeContext();
    const r = new CanvasTimelineRenderer(f.ctx);
    r.setModel(tm);
    r.resize(WIDTH, 360, 1);
    const ix = new TraceIndex(tm.decoder);
    r.render(view({ t0: vp.t0, nsPerPx: vp.nsPerPx, lanes: tm.lanesFor(1n), paymentEvents: ix.eventsOf(1n), traffic: new RunTraffic(tm, null) }));
    expect(f.text).toContain("partition");
    const sends = ix.eventsOf(1n).filter((s) => tm.decoder.kind(s) === EventKind.EvSend && tm.decoder.msg(s) === MsgKind.MsgCreditCancel);
    expect(sends.length).toBeGreaterThan(0);
  });

  // The frame's work is bounded by what is in view, not by the trace: only the window's events are visited and only
  // what lies in it reaches the canvas. Asserting this on counts, not milliseconds, keeps the correctness gate
  // independent of the machine's load; the time is logged, and the browser's frame budgets are in the benchmarks.
  // The timeout only bounds the whole run on a loaded machine.
  it("renders a 100,000-event trace with each frame's work bounded by its view while scrubbing", () => {
    const big = new TimelineModel(new BinaryTraceDecoder(benchmarkTrace(2800)));
    expect(big.length).toBeGreaterThanOrEqual(100_000);
    const bigIndex = new TraceIndex(big.decoder);
    expect(bigIndex.violations).toEqual([]);
    const { ctx, calls } = fakeContext();
    const r = new CanvasTimelineRenderer(ctx);
    r.setModel(big);
    r.resize(1440, 420, 2);
    const frames = 600;
    const ms: Record<string, number> = {};
    const meanGap = (big.endNs - big.startNs) / big.length;
    const paymentEvents = bigIndex.eventsOf(5n);
    const traffic = new RunTraffic(big, null);
    // About 400 and about 4,000 events in view, all traffic drawn behind the payment. The bounds are about 1.5 times
    // the most measured on this deterministic trace (in the window 440 and 4,249 events, drawn 159 and 1,504, canvas
    // calls 1,187 and 8,707); a frame that visited the whole trace would make some 100,000 or more.
    const bounds = { near: { window: 600, drawn: 250, calls: 1_800 }, far: { window: 6_000, drawn: 2_300, calls: 13_000 } } as const;
    for (const [name, perPx] of [["near", 0.3], ["far", 3]] as const) {
      const nsPerPx = meanGap * perPx;
      const most = { window: 0, drawn: 0, calls: 0 };
      let spent = 0;
      for (let i = 0; i < frames; i++) {
        const position = (i * 997) % big.length;
        const playheadNs = big.timeOf(position);
        calls.clear();
        const t0 = performance.now();
        const stats = r.render(
          view({
            position,
            playheadNs,
            t0: playheadNs - nsPerPx * 400,
            nsPerPx,
            lanes: big.lanesFor(5n),
            selectedTxn: 5n,
            paymentEvents,
            allTraffic: true,
            traffic,
          }),
        );
        spent += performance.now() - t0;
        let n = 0;
        for (const c of calls.values()) n += c;
        most.window = Math.max(most.window, stats.to - stats.from + 1);
        most.drawn = Math.max(most.drawn, stats.events);
        most.calls = Math.max(most.calls, n);
      }
      ms[name] = spent / frames;
      expect(most.window, `events in the ${name} window`).toBeLessThanOrEqual(bounds[name].window);
      expect(most.drawn, `events drawn in the ${name} view`).toBeLessThanOrEqual(bounds[name].drawn);
      expect(most.calls, `canvas calls a frame in the ${name} view`).toBeLessThanOrEqual(bounds[name].calls);
    }
    console.log(
      `timeline frame cost on ${String(big.length)} events (JS side, no rasterisation): ` +
        `${ms.near?.toFixed(3) ?? "?"} ms near, ${ms.far?.toFixed(3) ?? "?"} ms far`,
    );
  }, 60_000);
});
