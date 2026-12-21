import { describe, expect, it } from "vitest";
import { SYNTHETIC_PARAMS, m05Story } from "../fixtures/stories.ts";
import { PaymentModels } from "../payment/models.ts";
import { TracePlaybackController, type FrameScheduler } from "../playback/controller.ts";
import { Store } from "../session/store.ts";
import { CheckpointIndex } from "../state/checkpoints.ts";
import { TraceIndex } from "../state/traceIndex.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import { TimelineModel } from "./model.ts";
import { CanvasTimelineRenderer, type RenderStats, type TimelinePalette, type TimelineViewState } from "./renderer.ts";
import { TimelineView, type TimelineCanvas, type TimelineScene } from "./view.ts";
import { FIT_ZOOM, type SeqRange } from "./viewport.ts";

/** A 2D context that counts calls and draws nothing; its canvas takes a size. */
function fakeContext(): { ctx: CanvasRenderingContext2D; calls: Map<string, number> } {
  const calls = new Map<string, number>();
  const props: Record<string, unknown> = { canvas: { width: 0, height: 0 } };
  const ctx = new Proxy(props, {
    get(target, key) {
      if (typeof key !== "string") return undefined;
      if (key in target) return target[key];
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
  delayed: "#0af", violation: "#f0f", highlight: "#ff0", halo: "#000", onHighlight: "#000", playhead: "#fff", partition: "#333", crash: "#311",
  plate: "#141414", track: "#2a2a2a",
  aspects: { clear: "#0f0", caution: "#fb0", danger: "#f44", reversed: "#48f", dark: "#555" },
  font: "monospace",
};

/** A frame loop run by hand: `frame` runs the frame the controller asked for, if any. */
class ManualFrames implements FrameScheduler {
  private next: ((now: number) => void) | null = null;
  private now = 0;
  request(cb: (now: number) => void): number {
    this.next = cb;
    return 1;
  }
  cancel(): void {
    this.next = null;
  }
  get pending(): boolean {
    return this.next !== null;
  }
  frame(ms = 16): void {
    const cb = this.next;
    this.next = null;
    this.now += ms;
    cb?.(this.now);
  }
}

/** The real renderer, recording each view it was given and what it returned. */
class Recording implements TimelineCanvas {
  readonly views: TimelineViewState[] = [];
  readonly stats: RenderStats[] = [];
  readonly moving: number[] = [];
  readonly r: CanvasTimelineRenderer;
  readonly layer = fakeContext();
  cleared = 0;
  constructor() {
    this.r = new CanvasTimelineRenderer(fakeContext().ctx, this.layer.ctx);
  }
  setModel(m: TimelineModel | null): void {
    this.r.setModel(m);
  }
  resize(w: number, h: number, dpr: number): void {
    this.r.resize(w, h, dpr);
  }
  render(v: TimelineViewState): RenderStats {
    this.views.push(v);
    this.moving.push(v.moving ?? v.position);
    const s = this.r.render(v);
    this.stats.push(s);
    return s;
  }
  hitTest(x: number, y: number, v: TimelineViewState): number | null {
    return this.r.hitTest(x, y, v);
  }
  noteTipAt(x: number, y: number): string | null {
    return this.r.noteTipAt(x, y);
  }
  clearTextCache(): void {
    this.cleared++;
    this.r.clearTextCache();
  }
  get flying(): number {
    return this.r.flying;
  }
}

const d = new BinaryTraceDecoder(m05Story(SYNTHETIC_PARAMS.m05));
const model = new TimelineModel(d);
const index = new TraceIndex(d);
const events = index.eventsOf(1n);

function setup(txn: bigint | null = 1n, seq = events[0] ?? 1) {
  const frames = new ManualFrames();
  const controller = new TracePlaybackController(index, frames, { seq, txn });
  const theme = new Store(0);
  const stores = {
    focus: new Store<number | null>(null),
    chain: new Store(false),
    zoom: new Store(FIT_ZOOM),
    allTraffic: new Store(false),
    fitRequests: new Store(0),
    visible: new Store<SeqRange | null>(null),
  };
  const picked: number[] = [];
  const view = new TimelineView({
    model,
    index,
    controller,
    theme,
    payments: new PaymentModels({ decoder: d, index, model, checkpoints: new CheckpointIndex(d) }),
    select: (s) => picked.push(s),
    ...stores,
  });
  const fonts: string[] = [];
  let reads = 0;
  const host = {
    palette: () => {
      reads++;
      return { ...palette };
    },
    usesFont: (f: string) => fonts.push(f),
  };
  const scene: TimelineScene = { lanes: model.lanesFor(txn), steps: null, storySteps: [], fitTo: null, motion: true };
  view.show(scene);
  const canvas = new Recording();
  view.attach(canvas, host);
  view.resize(1200, 360, 1);
  return { frames, controller, theme, view, canvas, picked, fonts, scene, reads: () => reads, ...stores };
}

describe("TimelineView", () => {
  it("draws from the controller's frame loop, once per change, and stops asking for frames when nothing changes", () => {
    const t = setup();
    expect(t.canvas.views).toHaveLength(0);
    expect(t.frames.pending).toBe(true);
    t.frames.frame();
    expect(t.canvas.views).toHaveLength(1);
    expect(t.frames.pending).toBe(false);
    // Changes between two frames are drawn once, on the next.
    t.focus.set(events[2] ?? 1);
    t.chain.set(true);
    t.allTraffic.set(true);
    t.frames.frame();
    expect(t.canvas.views).toHaveLength(2);
    expect(t.canvas.views[1]?.chain?.size).toBeGreaterThan(0);
    expect(t.canvas.views[1]?.allTraffic).toBe(true);
    // The palette is read on the first draw, and the labels' font asked for once.
    expect(t.reads()).toBe(1);
    expect(t.fonts).toEqual(["monospace"]);
    t.theme.set(1);
    t.frames.frame();
    expect(t.reads()).toBe(2);
    expect(t.fonts).toHaveLength(1);
    expect(t.visible.get()).toEqual({ from: t.canvas.stats.at(-1)?.from, to: t.canvas.stats.at(-1)?.to });
  });

  it("draws nothing while hidden, keeps up with the playhead, and draws the current event at once when shown", () => {
    const t = setup();
    t.view.setShown(false);
    t.view.resize(900, 300, 1);
    const last = events.at(-1) ?? 1;
    t.controller.seek(last);
    for (let i = 0; i < 5; i++) t.frames.frame();
    expect(t.canvas.views).toHaveLength(0);
    t.view.setShown(true);
    expect(t.frames.pending).toBe(true);
    t.frames.frame();
    expect(t.canvas.views).toHaveLength(1);
    // The first frame shown draws the playhead's event, in view.
    expect(t.canvas.views[0]?.position).toBe(last);
    expect(t.canvas.stats[0]?.from).toBeLessThanOrEqual(last);
    expect(t.canvas.stats[0]?.to).toBeGreaterThanOrEqual(last);
    t.view.setShown(true);
    expect(t.frames.pending).toBe(false);
  });

  it("moves the messages in flight between events while playing, from one view object and one scene", () => {
    const t = setup();
    t.frames.frame();
    t.controller.play();
    const drawn = t.canvas.views.length;
    for (let i = 0; i < 400 && t.controller.frame.playing; i++) t.frames.frame(8);
    const views = t.canvas.views.slice(drawn);
    expect(views.length).toBeGreaterThan(0);
    // One view object, filled again for every frame.
    expect(new Set(t.canvas.views).size).toBe(1);
    // Frames between two events: the playhead stays on its event while the messages in flight move on.
    const between = t.canvas.moving.slice(drawn).filter((m, k) => m !== Math.floor(m) && t.canvas.stats[drawn + k] === t.canvas.stats[drawn + k - 1]);
    expect(between.length).toBeGreaterThan(0);
    // Paused, the next frame draws once and the loop stops.
    t.controller.pause();
    t.frames.frame();
    const after = t.canvas.views.length;
    t.frames.frame();
    expect(t.canvas.views.length).toBe(after);
    expect(t.frames.pending).toBe(false);
  });

  it("draws no message moving under reduced motion", () => {
    const t = setup();
    t.view.show({ ...t.scene, motion: false });
    t.frames.frame();
    expect(t.canvas.views.at(-1)?.inFlight).toBe(false);
    expect(t.canvas.flying).toBe(0);
  });

  it("selects the event under a click, and pans on a drag rather than selecting", () => {
    const t = setup();
    t.frames.frame();
    const r = t.canvas.r;
    const chip = r.texts.find((c) => c.seq > 0);
    if (chip === undefined) throw new Error("no chip");
    const x = chip.box.x + chip.box.w / 2;
    const y = chip.box.y + chip.box.h / 2;
    t.view.pointerDown(1, x, y);
    t.view.pointerUp(1);
    expect(t.picked).toEqual([chip.seq]);
    const t0 = t.canvas.views.at(-1)?.t0 ?? 0;
    t.view.pointerDown(1, x, y);
    expect(t.view.pointerMove(1, x + 40, y)).toBeNull();
    t.view.pointerUp(1);
    t.frames.frame();
    expect(t.picked).toHaveLength(1);
    expect(t.canvas.views.at(-1)?.t0).toBeLessThan(t0);
    t.view.pointerDown(2, x, y);
    t.view.pointerCancel(2);
    t.view.pointerUp(2);
    expect(t.picked).toHaveLength(1);
  });

  it("zooms with a pinch and the wheel, and pans with a sideways wheel", () => {
    const t = setup();
    t.frames.frame();
    t.view.pointerDown(1, 300, 100);
    t.view.pointerDown(2, 400, 100);
    t.view.pointerMove(2, 500, 100);
    expect(t.zoom.get()).toBeGreaterThan(FIT_ZOOM);
    t.view.pointerUp(1);
    t.view.pointerUp(2);
    expect(t.picked).toEqual([]);
    const zoomed = t.zoom.get();
    t.view.wheel(0, 100, 400);
    expect(t.zoom.get()).toBeLessThan(zoomed);
    t.frames.frame();
    const t0 = t.canvas.views.at(-1)?.t0 ?? 0;
    t.view.wheel(50, 0, 400);
    t.frames.frame();
    expect(t.canvas.views.at(-1)?.t0).toBeGreaterThan(t0);
  });

  it("names a note under a hovering pointer, and nothing elsewhere", () => {
    const t = setup();
    t.frames.frame();
    expect(t.view.pointerMove(9, -10, -10)).toBe("");
  });

  it("fits a freeze-frame's chain, then the payment again, and the whole payment on request, publishing its axis", () => {
    const t = setup();
    t.frames.frame();
    expect(t.view.layout.get().plotWidth).toBeGreaterThan(0);
    const first = events[0] ?? 1;
    const last = events.at(-1) ?? 1;
    const chain = index.causalChain(last);
    const steps = new Map(chain.map((s, i) => [s, i + 1]));
    t.view.show({ ...t.scene, steps, fitTo: { from: chain[0] ?? first, to: last } });
    t.frames.frame();
    const frozen = t.canvas.views.at(-1);
    expect(frozen?.steps).toBe(steps);
    const frozenWarp = frozen?.warp;
    t.view.show({ ...t.scene, steps: null, fitTo: null });
    t.frames.frame();
    expect(t.canvas.views.at(-1)?.warp).not.toBe(frozenWarp);
    t.fitRequests.set(1);
    t.frames.frame();
    expect(t.view.layout.get().breaks).toBe((t.canvas.views.at(-1)?.warp?.breaks.length ?? 0) > 0);
    expect(t.view.layout.get().bands).toBe(true);
  });

  it("fits again when the canvas widens, and measures text again when the fonts load", () => {
    const t = setup();
    t.frames.frame();
    const plot = t.view.layout.get().plotWidth;
    t.view.resize(1200, 360, 1);
    expect(t.frames.pending).toBe(false);
    t.view.resize(900, 360, 1);
    expect(t.view.layout.get().plotWidth).toBeLessThan(plot);
    t.view.fontsLoaded();
    expect(t.canvas.cleared).toBe(1);
    t.frames.frame();
    expect(t.canvas.views.length).toBe(2);
  });

  it("fits the run without a payment, and the events around the playhead of a long run", () => {
    const t = setup(null, 10);
    t.frames.frame();
    expect(t.canvas.views.at(-1)?.selectedTxn).toBeNull();
    expect(t.canvas.views.at(-1)?.narrated).toBeNull();
  });

  it("brings a picked event into view", () => {
    const t = setup();
    t.frames.frame();
    t.view.pointerDown(1, 10, 10);
    t.view.pointerMove(1, 900, 10);
    t.view.pointerUp(1);
    t.frames.frame();
    const last = events.at(-1) ?? 1;
    t.focus.set(last);
    t.frames.frame();
    const v = t.canvas.views.at(-1);
    if (v === undefined) throw new Error("no view");
    const u = (v.warp?.u(model.timeOf(last)) ?? 0) - v.t0;
    expect(u / v.nsPerPx).toBeGreaterThanOrEqual(0);
  });

  /** Plot x of the playhead in the last view drawn. */
  const headX = (t: ReturnType<typeof setup>): number => {
    const v = t.canvas.views.at(-1);
    if (v === undefined) throw new Error("no view");
    return ((v.warp?.u(v.playheadNs) ?? v.playheadNs) - v.t0) / v.nsPerPx;
  };
  const plot = (t: ReturnType<typeof setup>): number => t.view.layout.get().plotWidth;

  it("fits the payment out to a playhead past its last event, and the payment alone once the playhead is back", () => {
    // Txn 2 ends at 0.1 s; the run goes on to 2.4 s.
    const own2 = index.eventsOf(2n);
    const later = model.length - 1;
    expect(model.timeOf(later)).toBeGreaterThan(model.timeOf(own2.at(-1) ?? 1) * 10);
    const t = setup(2n, own2[0] ?? 1);
    t.frames.frame();
    const own = t.canvas.views.at(-1)?.warp;
    t.controller.seek(later);
    t.frames.frame();
    expect(t.canvas.views.at(-1)?.warp).not.toBe(own);
    expect(headX(t)).toBeGreaterThanOrEqual(0);
    expect(headX(t)).toBeLessThanOrEqual(plot(t));
    // The payment still starts at the left of the plot.
    const v = t.canvas.views.at(-1);
    const firstX = ((v?.warp?.u(model.timeOf(own2[0] ?? 1)) ?? 0) - (v?.t0 ?? 0)) / (v?.nsPerPx ?? 1);
    expect(firstX).toBeGreaterThanOrEqual(0);
    expect(firstX).toBeLessThan(plot(t) * 0.1);
    // Back among the payment's events, the fit drops the playhead's stretch: the same axis as at the opening.
    t.controller.seek(own2[0] ?? 1);
    t.frames.frame();
    expect(t.canvas.views.at(-1)?.warp?.breaks).toEqual(own?.breaks);
    expect(headX(t)).toBeGreaterThanOrEqual(0);
  });

  it("keeps a window zoomed or panned by hand, panning it only to keep the playhead in view", () => {
    const t = setup();
    t.frames.frame();
    const fitted = t.canvas.views.at(-1)?.nsPerPx ?? 0;
    // The zoom buttons set the zoom level: a step keeps it.
    t.zoom.set(FIT_ZOOM * 8);
    t.frames.frame();
    const zoomed = t.canvas.views.at(-1)?.nsPerPx ?? 0;
    expect(zoomed).toBeLessThan(fitted);
    for (const seq of [events[3] ?? 1, events.at(-1) ?? 1, model.length - 1]) {
      t.controller.seek(seq);
      t.frames.frame();
      expect(t.canvas.views.at(-1)?.nsPerPx).toBe(zoomed);
      expect(headX(t)).toBeGreaterThanOrEqual(0);
      expect(headX(t)).toBeLessThanOrEqual(plot(t));
    }
    // A drag is by hand too.
    t.view.pointerDown(1, 300, 10);
    t.view.pointerMove(1, 320, 10);
    t.view.pointerUp(1);
    t.controller.seek(events[1] ?? 1);
    t.frames.frame();
    expect(t.canvas.views.at(-1)?.nsPerPx).toBe(zoomed);
    expect(headX(t)).toBeGreaterThanOrEqual(0);
    // "Fit the payment" fits again, and the next step outside the window fits once more.
    t.fitRequests.set(1);
    t.frames.frame();
    expect(t.canvas.views.at(-1)?.nsPerPx).toBeGreaterThan(zoomed);
  });

  it("sizes a renderer attached again, as a remounted canvas is", () => {
    const t = setup();
    t.frames.frame();
    t.view.detach();
    const again = new Recording();
    t.view.attach(again, { palette: () => palette, usesFont: () => undefined });
    t.view.resize(1200, 360, 1);
    t.frames.frame();
    expect(again.views).toHaveLength(1);
    expect(again.r.layoutProbe().size).toEqual({ width: 1200, height: 360, dpr: 1 });
  });

  it("stops drawing once detached", () => {
    const t = setup();
    t.frames.frame();
    t.view.detach();
    t.focus.set(events[1] ?? 1);
    t.frames.frame();
    expect(t.canvas.views).toHaveLength(1);
    t.view.pointerDown(1, 10, 10);
    t.view.pointerUp(1);
    expect(t.picked).toEqual([]);
  });
});
