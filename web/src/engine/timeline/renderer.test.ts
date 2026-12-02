import { describe, expect, it } from "vitest";
import { STORIES } from "../../fixtures/catalog.ts";
import { benchmarkTrace, m05Story } from "../fixtures/stories.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import { TraceIndex } from "../state/traceIndex.ts";
import { FlightStatus, TimelineModel } from "./model.ts";
import { CanvasTimelineRenderer, type TimelinePalette, type TimelineViewState } from "./renderer.ts";

/** A 2D context that records call counts and draws nothing. */
function fakeContext(): { ctx: CanvasRenderingContext2D; calls: Map<string, number> } {
  const calls = new Map<string, number>();
  const props: Record<string, unknown> = {};
  const ctx = new Proxy(props, {
    get(target, key) {
      if (typeof key !== "string") return undefined;
      if (key in target) return target[key];
      if (key === "canvas") return undefined;
      return () => {
        calls.set(key, (calls.get(key) ?? 0) + 1);
      };
    },
    set(target, key, value) {
      if (typeof key === "string") target[key] = value;
      return true;
    },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

const palette: TimelinePalette = {
  bg: "#000", laneBg: "#111", laneBgAlt: "#121", grid: "#222", text: "#fff", textDim: "#aaa",
  lanes: ["#a00", "#0a0", "#00a", "#aa0"], delivered: "#fff", dropped: "#f00", duplicate: "#fa0",
  delayed: "#0af", violation: "#f0f", highlight: "#ff0", playhead: "#fff", partition: "#333", crash: "#311",
  font: "monospace",
};

const m05 = STORIES.find((s) => s.id === "m05");
if (m05 === undefined) throw new Error("m05 story missing");

describe("TimelineModel", () => {
  const model = new TimelineModel(new BinaryTraceDecoder(m05Story(m05)));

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
      "switch:switch",
      "bank1:remitter",
      "bank2:beneficiary",
    ]);
    expect(model.lanesFor(2n).map((l) => l.label)).toEqual(["psp", "switch", "bank2", "bank1"]);
  });

  it("returns long flights that span the whole window", () => {
    const seen: number[] = [];
    model.forEachFlight(80, 86, (i) => seen.push(i));
    const late = seen.some((i) => (model.flightEnd[i] ?? 0) - (model.flightSend[i] ?? 0) > 30);
    expect(late).toBe(true);
  });
});

describe("CanvasTimelineRenderer", () => {
  const model = new TimelineModel(new BinaryTraceDecoder(m05Story(m05)));
  const view = (over: Partial<TimelineViewState> = {}): TimelineViewState => ({
    position: 60,
    pxPerEvent: 18,
    lanes: model.lanesFor(1n),
    selectedTxn: 1n,
    focus: null,
    chain: null,
    palette,
    ...over,
  });

  it("draws only the visible window", () => {
    const { ctx } = fakeContext();
    const r = new CanvasTimelineRenderer(ctx);
    r.setModel(model);
    r.resize(400, 300, 1);
    const stats = r.render(view());
    expect(stats.to - stats.from).toBeLessThanOrEqual(Math.ceil((400 - 64) / 18) + 1);
    expect(stats.events).toBeGreaterThan(0);
  });

  it("hit-tests the event under a point", () => {
    const { ctx } = fakeContext();
    const r = new CanvasTimelineRenderer(ctx);
    r.setModel(model);
    r.resize(1200, 300, 1);
    const v = view({ position: 89 });
    const stats = r.render(v);
    // The violation is at bank2 (lane 3) at the last columns.
    const laneH = (300 - 24) / 4;
    let found: number | null = null;
    for (let x = 104; x < 1200 && found !== 89; x += 2) {
      found = r.hitTest(x, 24 + laneH * 3.5, v);
    }
    expect(found).toBe(89);
    expect(stats.to).toBe(model.length);
  });

  it("renders a 100,000-event trace within a 60 fps frame budget while scrubbing", () => {
    const big = new TimelineModel(new BinaryTraceDecoder(benchmarkTrace(2800)));
    expect(big.length).toBeGreaterThanOrEqual(100_000);
    const index = new TraceIndex(big.decoder);
    expect(index.violations).toEqual([]);
    const { ctx } = fakeContext();
    const r = new CanvasTimelineRenderer(ctx);
    r.setModel(big);
    r.resize(1440, 420, 2);
    const frames = 600;
    const results: Record<string, number> = {};
    for (const px of [18, 2]) {
      const t0 = performance.now();
      for (let i = 0; i < frames; i++) {
        const position = (i * 997) % big.length;
        r.render(view({ position, pxPerEvent: px, lanes: big.lanesFor(5n), selectedTxn: 5n }));
      }
      results[`px${px}`] = (performance.now() - t0) / frames;
    }
    console.log(
      `timeline frame cost on ${big.length} events (JS side, no rasterisation): ` +
        `${results.px18?.toFixed(3)} ms at 18 px/event, ${results.px2?.toFixed(3)} ms at 2 px/event`,
    );
    expect(results.px18).toBeLessThan(16.7);
    expect(results.px2).toBeLessThan(16.7);
  });
});
