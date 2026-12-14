import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { STORIES, storyUrl, type StoryInfo } from "../../fixtures/catalog.ts";
import { PaymentModel } from "../payment/model.ts";
import { PaymentModels } from "../payment/models.ts";
import type { Aspect } from "../payment/types.ts";
import { TracePlaybackController, type FrameScheduler } from "../playback/controller.ts";
import { CheckpointIndex } from "../state/checkpoints.ts";
import { TraceIndex } from "../state/traceIndex.ts";
import { TimelineModel } from "../timeline/model.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import { CanvasYardRenderer, aspectColour, type Layer, type YardPalette, type YardRenderer } from "./renderer.ts";
import { YardScene } from "./scene.ts";
import { YardStage } from "./stage.ts";

// The canvas renderer writes every label of every frame of every bundled
// story, and the stage draws from the playback controller. A recording
// context stands in for the canvas.

const PALETTE: YardPalette = {
  panel: "panel",
  plate: "plate",
  text: "text",
  muted: "muted",
  trackOff: "trackOff",
  trackOn: "trackOn",
  lampOff: "lampOff",
  clear: "clear",
  caution: "caution",
  danger: "danger",
  reversed: "reversed",
  car: "car",
  carText: "carText",
  dim: "dim",
  font: "mono",
};

interface Recording {
  readonly ctx: CanvasRenderingContext2D;
  readonly texts: string[];
  readonly calls: Map<string, number>;
  readonly canvas: { width: number; height: number; style: Record<string, string> };
}

/** A 2D context that records the text it is asked to write and counts every other call. */
function recording(): Recording {
  const texts: string[] = [];
  const calls = new Map<string, number>();
  const canvas = { width: 0, height: 0, style: {} as Record<string, string> };
  const state: Record<string | symbol, unknown> = { canvas };
  const ctx = new Proxy(state, {
    get(t, k) {
      if (k in t) return t[k];
      return (...args: unknown[]) => {
        calls.set(String(k), (calls.get(String(k)) ?? 0) + 1);
        if (k === "fillText") texts.push(String(args[0]));
      };
    },
    set(t, k, v) {
      t[k] = v;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, texts, calls, canvas };
}

function layerOf(r: Recording): Layer {
  return {
    ctx: r.ctx,
    image: {} as CanvasImageSource,
    resize: (w, h) => {
      r.canvas.width = w;
      r.canvas.height = h;
    },
  };
}

function sources(story: StoryInfo) {
  const d = new BinaryTraceDecoder(new Uint8Array(readFileSync(fileURLToPath(storyUrl(story)))).buffer);
  const index = new TraceIndex(d);
  return { decoder: d, index, model: new TimelineModel(d), checkpoints: new CheckpointIndex(d) };
}

const runs = STORIES.map((story) => ({ id: story.id, story, src: sources(story) }));

describe.each(runs)("the canvas renderer on $id", ({ story, src }) => {
  const scene = new YardScene(new PaymentModel(src, story.focusTxn), 890);

  it("writes every label of every frame", () => {
    const main = recording();
    const fixed = recording();
    const r = new CanvasYardRenderer(main.ctx, layerOf(fixed));
    r.setScene(scene);
    r.setPalette(PALETTE);
    r.resize(890, scene.geometry.height, 2);
    for (const f of scene.all()) {
      main.texts.length = 0;
      r.render(f.seq);
      const want = [
        ...f.texts.flatMap((t) => t.lines),
        ...f.signals.map((s) => s.name),
        ...f.cars.flatMap((c) => c.lines),
        ...scene.geometry.junction.nodes.flatMap((n) => n.lines),
      ];
      for (const w of want) expect(main.texts, `event ${String(f.seq)}`).toContain(w);
    }
    for (const t of scene.fixed) for (const l of t.lines) expect(fixed.texts).toContain(l);
  });

  it("sizes the canvas in device pixels and the element in CSS pixels", () => {
    const main = recording();
    const fixed = recording();
    const r = new CanvasYardRenderer(main.ctx, layerOf(fixed));
    r.resize(890, scene.geometry.height, 2);
    expect(main.canvas.width).toBe(1780);
    expect(main.canvas.height).toBe(scene.geometry.height * 2);
    expect(main.canvas.style.width).toBe("890px");
    expect(fixed.canvas.width).toBe(1780);
  });

  it("draws the fixed layer once until the scene, the size, or the palette changes", () => {
    const main = recording();
    const fixed = recording();
    const r = new CanvasYardRenderer(main.ctx, layerOf(fixed));
    r.setScene(scene);
    r.render(1);
    expect(main.calls.size).toBe(0);
    r.resize(890, scene.geometry.height, 1);
    r.resize(890, scene.geometry.height, 1);
    r.setPalette(PALETTE);
    const frames = scene.all();
    for (const f of frames) r.render(f.seq);
    expect(fixed.calls.get("fillRect")).toBeGreaterThan(0);
    const once = fixed.calls.get("fillRect");
    for (const f of frames) r.render(f.seq);
    expect(fixed.calls.get("fillRect")).toBe(once);
    expect(main.calls.get("drawImage")).toBe(2 * frames.length);
    r.setPalette(PALETTE);
    r.render(1);
    expect(fixed.calls.get("fillRect")).toBeGreaterThan(once ?? 0);
  });

  it("draws only the panel without a scene", () => {
    const main = recording();
    const fixed = recording();
    const r = new CanvasYardRenderer(main.ctx, layerOf(fixed));
    r.setPalette(PALETTE);
    r.resize(300, 100, 1);
    r.setScene(null);
    r.render(1);
    expect(main.texts).toHaveLength(0);
    expect(fixed.calls.get("fillRect")).toBe(1);
  });

  it("draws nothing on an empty canvas, which has no layer to copy", () => {
    const main = recording();
    const fixed = recording();
    const r = new CanvasYardRenderer(main.ctx, layerOf(fixed));
    r.setPalette(PALETTE);
    r.resize(890, 0, 1);
    r.setScene(null);
    r.render(1);
    expect(main.calls.get("drawImage")).toBeUndefined();
    expect(fixed.calls.size).toBe(0);
  });
});

describe("aspect colours", () => {
  it.each(["clear", "caution", "danger", "reversed", "dark"] as const)("takes %s from the palette", (a: Aspect) => {
    expect(aspectColour(PALETTE, a)).toBe(a === "dark" ? PALETTE.lampOff : PALETTE[a]);
  });
});

/** Records what the stage asks of its renderer. */
class Spy implements YardRenderer {
  readonly sizes: [number, number, number][] = [];
  readonly scenes: (YardScene | null)[] = [];
  readonly renders: number[] = [];
  palettes = 0;
  resize(w: number, h: number, dpr: number): void {
    this.sizes.push([w, h, dpr]);
  }
  setScene(s: YardScene | null): void {
    this.scenes.push(s);
  }
  setPalette(): void {
    this.palettes++;
  }
  render(seq: number): void {
    this.renders.push(seq);
  }
}

const idle: FrameScheduler = { request: () => 1, cancel: () => undefined };

describe("the yard stage", () => {
  const run = runs.find((r) => r.id === "bug") ?? runs[0];
  if (run === undefined) throw new Error("no stories");
  const { src, story } = run;

  function setup() {
    const controller = new TracePlaybackController(src.index, idle, { seq: 0, txn: story.focusTxn });
    const stage = new YardStage(controller, new PaymentModels(src));
    const spy = new Spy();
    return { controller, stage, spy };
  }

  it("draws nothing until it has a width", () => {
    const { stage, spy } = setup();
    stage.attach(spy);
    expect(spy.scenes).toEqual([null]);
    expect(stage.view.get().description).toHaveLength(0);
    expect(stage.view.get().txn).toBe(story.focusTxn);
  });

  it("builds the selected payment's scene for its width and draws the playhead's frame", () => {
    const { controller, stage, spy } = setup();
    stage.attach(spy);
    stage.resize(890.6, 2);
    stage.resize(890, 2);
    const scene = spy.scenes.at(-1);
    expect(scene?.geometry.width).toBe(890);
    expect(spy.sizes.at(-1)).toEqual([890, scene?.geometry.height, 2]);
    const steps = scene === null || scene === undefined ? [] : scene.all();
    const target = steps[Math.floor(steps.length / 2)]?.seq ?? 1;
    controller.seek(target);
    expect(spy.renders.at(-1)).toBe(target);
    expect(stage.view.get().description).toBe(scene?.at(target).description);
  });

  it("does not draw again while the frame on screen stays the same", () => {
    const { controller, stage, spy } = setup();
    stage.attach(spy);
    stage.resize(890, 1);
    const scene = spy.scenes.at(-1);
    const frames = scene?.all() ?? [];
    const a = frames[1]?.seq ?? 1;
    const b = frames[2]?.seq ?? 2;
    controller.seek(a);
    const drawn = spy.renders.length;
    // Events of other payments between two frames of this one leave its picture as it is.
    for (let s = a + 1; s < b; s++) controller.seek(s);
    expect(spy.renders.length).toBe(drawn);
    controller.seek(b);
    expect(spy.renders.length).toBe(drawn + 1);
  });

  it("rebuilds when the selected payment changes, and empties without one", () => {
    const { controller, stage, spy } = setup();
    stage.attach(spy);
    stage.resize(890, 1);
    controller.selectTxn(null);
    expect(spy.scenes.at(-1)).toBeNull();
    expect(stage.view.get()).toEqual({ txn: null, description: [] });
    controller.selectTxn(story.focusTxn);
    expect(spy.scenes.at(-1)).not.toBeNull();
  });

  it("redraws on a new palette, and stops drawing once detached", () => {
    const { controller, stage, spy } = setup();
    stage.attach(spy);
    stage.resize(890, 1);
    const before = spy.renders.length;
    stage.setPalette(PALETTE);
    expect(spy.palettes).toBe(1);
    expect(spy.renders.length).toBe(before + 1);
    stage.detach();
    controller.seek(controller.frame.seq + 5);
    expect(spy.renders.length).toBe(before + 1);
  });
});
