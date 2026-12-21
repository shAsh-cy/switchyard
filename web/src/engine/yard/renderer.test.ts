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
import { Store } from "../session/store.ts";
import { MAX_MOTION_FRAMES, MOTION_MS } from "./motion.ts";
import { BAR_W, CanvasYardRenderer, NO_SELECTION, TRACK_W, aspectColour, type Layer, type YardPalette, type YardRenderer, type YardSelection } from "./renderer.ts";
import { YardScene, type SceneFrame } from "./scene.ts";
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
  select: "select",
  font: "mono",
};

interface Recording {
  readonly ctx: CanvasRenderingContext2D;
  readonly texts: string[];
  readonly calls: Map<string, number>;
  /** The stroke colour of every rectangle outlined, and whether a dash was set for it. */
  readonly outlines: { readonly colour: unknown; readonly dashed: boolean; readonly x: number; readonly y: number }[];
  /** The stroke colour of every path stroked. */
  readonly strokes: unknown[];
  readonly canvas: { width: number; height: number; style: Record<string, string> };
}

/** A 2D context that records the text it is asked to write and counts every other call. */
function recording(): Recording {
  const texts: string[] = [];
  const calls = new Map<string, number>();
  const outlines: { colour: unknown; dashed: boolean; x: number; y: number }[] = [];
  const strokes: unknown[] = [];
  const canvas = { width: 0, height: 0, style: {} as Record<string, string> };
  const state: Record<string | symbol, unknown> = { canvas, dash: [] };
  const ctx = new Proxy(state, {
    get(t, k) {
      if (k in t) return t[k];
      return (...args: unknown[]) => {
        calls.set(String(k), (calls.get(String(k)) ?? 0) + 1);
        if (k === "fillText") texts.push(String(args[0]));
        if (k === "setLineDash") t.dash = args[0];
        if (k === "stroke") strokes.push(t.strokeStyle);
        if (k === "strokeRect") outlines.push({ colour: t.strokeStyle, dashed: Array.isArray(t.dash) && t.dash.length > 0, x: Number(args[0]), y: Number(args[1]) });
      };
    },
    set(t, k, v) {
      t[k] = v;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, texts, calls, outlines, strokes, canvas };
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
      r.render(f, null, 1);
      const want = [
        ...f.texts.flatMap((t) => t.lines),
        ...f.signals.map((s) => s.name),
        ...f.cars.flatMap((c) => c.lines),
        ...scene.geometry.junction.nodes.flatMap((n) => n.lines),
      ];
      for (const w of want) expect(main.texts, `event ${String(f.seq)}`).toContain(w);
    }
    // The nameplates are fixed; the points' names change colour with the state, so each frame writes them.
    for (const t of scene.fixed) for (const l of t.lines) expect(t.kind === "plate" ? fixed.texts : main.texts).toContain(l);
  });

  it("outlines lost and waiting cars in a neutral colour, keeping the signal colours for signals and the alarm", () => {
    const main = recording();
    const r = new CanvasYardRenderer(main.ctx, layerOf(recording()));
    r.setScene(scene);
    r.setPalette(PALETTE);
    r.resize(890, scene.geometry.height, 1);
    for (const f of scene.all()) {
      if (!f.cars.some((c) => c.phase === "lost" || c.phase === "held")) continue;
      main.outlines.length = 0;
      r.render(f, null, 1);
      // A lost car's broken outline; the clamp's empty place is dashed in the alarm's colour, as the buffer stop's tests say.
      const onCar = (o: { x: number; y: number }) => f.cars.some((c) => o.x === c.box.x - 0.5 && o.y === c.box.y - 0.5);
      for (const o of main.outlines.filter((x) => x.dashed && onCar(x))) expect(o.colour, `event ${String(f.seq)}`).toBe("muted");
      // The outline of a car stands half a pixel outside its box.
      for (const c of f.cars) {
        if (c.offending || c.refused) continue;
        const edges = main.outlines.filter((o) => o.x === c.box.x - 0.5 && o.y === c.box.y - 0.5);
        for (const o of edges) expect(o.colour, `event ${String(f.seq)}: ${c.car.label}`).toBe("muted");
      }
    }
  });

  it("keeps every leg of the points whole: nothing in the panel's colour is stroked over track", () => {
    const main = recording();
    const fixed = recording();
    const r = new CanvasYardRenderer(main.ctx, layerOf(fixed));
    r.setScene(scene);
    r.setPalette(PALETTE);
    r.resize(890, scene.geometry.height, 1);
    const frames = scene.all();
    // Still frames and every move between them, the points thrown partway.
    for (const [i, f] of frames.entries()) {
      r.render(f, null, 1);
      r.render(f, frames[i - 1] ?? null, 0.2);
    }
    expect(fixed.strokes).toContain("trackOff");
    expect(main.strokes).toContain("trackOn");
    expect([...fixed.strokes, ...main.strokes]).not.toContain("panel");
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
    r.render(scene.at(1), null, 1);
    expect(main.calls.size).toBe(0);
    r.resize(890, scene.geometry.height, 1);
    r.resize(890, scene.geometry.height, 1);
    r.setPalette(PALETTE);
    const frames = scene.all();
    for (const f of frames) r.render(f, null, 1);
    expect(fixed.calls.get("fillRect")).toBeGreaterThan(0);
    const once = fixed.calls.get("fillRect");
    for (const f of frames) r.render(f, null, 1);
    expect(fixed.calls.get("fillRect")).toBe(once);
    expect(main.calls.get("drawImage")).toBe(2 * frames.length);
    r.setPalette(PALETTE);
    r.render(scene.at(1), null, 1);
    expect(fixed.calls.get("fillRect")).toBeGreaterThan(once ?? 0);
  });

  it("draws only the panel without a scene", () => {
    const main = recording();
    const fixed = recording();
    const r = new CanvasYardRenderer(main.ctx, layerOf(fixed));
    r.setPalette(PALETTE);
    r.resize(300, 100, 1);
    r.setScene(null);
    r.render(scene.at(1), null, 1);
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
    r.render(scene.at(1), null, 1);
    expect(main.calls.get("drawImage")).toBeUndefined();
    expect(fixed.calls.size).toBe(0);
  });
});

describe.each(runs)("moving between the frames of $id", ({ story, src }) => {
  const scene = new YardScene(new PaymentModel(src, story.focusTxn), 890);

  it("writes every car of both frames partway through every move, and lifts the cars of the new frame", () => {
    const main = recording();
    const r = new CanvasYardRenderer(main.ctx, layerOf(recording()));
    r.setScene(scene);
    r.setPalette(PALETTE);
    r.resize(890, scene.geometry.height, 1);
    const frames = scene.all();
    for (let i = 1; i < frames.length; i++) {
      const a = frames[i - 1];
      const b = frames[i];
      if (a === undefined || b === undefined) continue;
      for (const t of [0, 0.3, 0.7, 1]) {
        main.texts.length = 0;
        r.render(b, a, t);
        const gone = a.cars.filter((c) => !b.cars.some((x) => x.car.id === c.car.id));
        const want = [...b.cars.filter((c) => t > 0 || a.cars.some((x) => x.car.id === c.car.id)), ...(t < 1 ? gone : [])];
        for (const c of want) for (const l of c.lines) expect(main.texts, `event ${String(b.seq)} at ${String(t)}`).toContain(l);
      }
    }
  });
});

/** A context that logs every drawing call with its arguments and the style it draws in; copies of a layer apart. */
function ops(): { ctx: CanvasRenderingContext2D; log: string[]; copies: number } {
  const out = { log: [] as string[], copies: 0, ctx: null as unknown as CanvasRenderingContext2D };
  const canvas = { width: 0, height: 0, style: {} as Record<string, string> };
  const state: Record<string | symbol, unknown> = { canvas, dash: [], globalAlpha: 1 };
  out.ctx = new Proxy(state, {
    get(t, k) {
      if (k in t) return t[k];
      return (...args: unknown[]) => {
        if (k === "setLineDash") t.dash = args[0];
        if (k === "setTransform" || k === "setLineDash") return;
        if (k === "drawImage") {
          out.copies++;
          return;
        }
        // The style a call paints in: a fill's colour, a stroke's colour, width, ends and dash, a text's face too.
        const name = String(k);
        const fill = name === "fill" || name === "fillRect";
        const stroke = name === "stroke" || name === "strokeRect";
        const style = name === "fillText" ? [t.fillStyle, t.globalAlpha, t.font, t.textBaseline] : fill ? [t.fillStyle, t.globalAlpha] : stroke ? [t.strokeStyle, t.globalAlpha, t.lineWidth, t.lineCap, t.lineJoin, String(t.dash)] : [];
        out.log.push(`${name}(${args.map((x) => (typeof x === "number" ? x.toFixed(3) : JSON.stringify(x))).join(",")}) ${style.map(String).join(" ")}`);
      };
    },
    set(t, k, v) {
      t[k] = v;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  return out;
}

describe.each(runs)("drawing once per move what a move of $id does not change", ({ story, src }) => {
  const scene = new YardScene(new PaymentModel(src, story.focusTxn), 890);

  it("draws the same picture as drawing it all each frame, at every point of every move, with fewer calls a frame", () => {
    const setup = (r: CanvasYardRenderer) => {
      r.setScene(scene);
      r.setPalette(PALETTE);
      r.resize(890, scene.geometry.height, 1);
    };
    const whole = ops();
    const plain = new CanvasYardRenderer(whole.ctx, { ctx: ops().ctx, image: {} as CanvasImageSource, resize: () => undefined });
    const main = ops();
    const move = ops();
    const cached = new CanvasYardRenderer(main.ctx, { ctx: ops().ctx, image: {} as CanvasImageSource, resize: () => undefined }, { ctx: move.ctx, image: {} as CanvasImageSource, resize: () => undefined });
    setup(plain);
    setup(cached);
    const frames = scene.all();
    let before = 0;
    let after = 0;
    for (let i = 0; i < frames.length; i++) {
      const b = frames[i];
      if (b === undefined) continue;
      const a = frames[i - 1] ?? null;
      move.log.length = 0;
      for (const t of a === null ? [1] : [0, 0.3, 0.7, 1]) {
        whole.log.length = 0;
        main.log.length = 0;
        const drawnOnce = move.log.length;
        plain.render(b, a, t);
        cached.render(b, a, t);
        // The move layer is drawn on the move's first frame only.
        if (t !== 0 && a !== null) expect(move.log.length).toBe(drawnOnce);
        const at = `event ${String(b.seq)} at ${String(t)}`;
        expect([...move.log, ...main.log].sort(), at).toEqual([...whole.log].sort());
        before += whole.log.length;
        after += main.log.length;
      }
    }
    // A frame draws at most half the calls it drew without the move layer.
    expect(after).toBeLessThan(before / 2);
  });
});

/** A context that logs each stroke and fill with the style it was drawn in, and each arc, in drawing order. */
function strokes(): { ctx: CanvasRenderingContext2D; log: string[] } {
  const log: string[] = [];
  const canvas = { width: 0, height: 0, style: {} as Record<string, string> };
  const state: Record<string | symbol, unknown> = { canvas, lineWidth: 1, strokeStyle: "", fillStyle: "" };
  const ctx = new Proxy(state, {
    get(t, k) {
      if (k in t) return t[k];
      return () => {
        if (k === "stroke") log.push(`stroke ${String(t.strokeStyle)} ${String(t.lineWidth)}`);
        if (k === "fillRect") log.push(`fill ${String(t.fillStyle)}`);
        if (k === "arc") log.push("arc");
      };
    },
    set(t, k, v) {
      t[k] = v;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, log };
}

describe("the buffer stop", () => {
  const draw = (id: string, pick: (m: PaymentModel, scene: YardScene) => SceneFrame | undefined): string[] => {
    const run = runs.find((r) => r.id === id);
    if (run === undefined) throw new Error(id);
    const m = new PaymentModel(run.src, run.story.focusTxn);
    const scene = new YardScene(m, 892);
    const f = pick(m, scene);
    if (f === undefined) throw new Error("no frame");
    const r = strokes();
    const renderer = new CanvasYardRenderer(r.ctx, { ctx: strokes().ctx, image: {} as CanvasImageSource, resize: () => undefined });
    renderer.resize(892, scene.geometry.height, 1);
    renderer.setPalette(PALETTE);
    renderer.setScene(scene);
    renderer.render(f, null, 1);
    return r.log;
  };

  it("is a bar as thick as track with a padlock while a tombstone stands", () => {
    const log = draw("timeout", (_, scene) => scene.all().find((f) => f.links.some((l) => l.clamp === "locked")));
    const bar = log.indexOf(`stroke reversed ${String(BAR_W)}`);
    expect(bar).toBeGreaterThanOrEqual(0);
    // The padlock: its body, then its shackle's arc.
    expect(log.slice(bar + 1, bar + 4)).toEqual(["fill reversed", "arc", "stroke reversed 2"]);
  });

  it("left open at the caught bug's bank stays drawn over the alarm's veil, with the tag that says why", () => {
    const log = draw("bug", (_, scene) => scene.all().find((f) => f.alarm));
    const veil = log.indexOf("fill dim");
    expect(veil).toBeGreaterThanOrEqual(0);
    // The violation's section in the alarm's colour, and the open padlock's shackle at the empty clamp's place.
    expect(log.slice(veil)).toContain(`stroke danger ${String(TRACK_W)}`);
    expect(log.slice(veil)).toContain("stroke danger 2");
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
  /** Each render: the target frame's event, the frame moved from (null at rest), and the progress. */
  readonly renders: { to: number; from: number | null; t: number }[] = [];
  readonly selections: YardSelection[] = [];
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
  setSelection(s: YardSelection): void {
    this.selections.push(s);
  }
  render(to: SceneFrame, from: SceneFrame | null, t: number): void {
    this.renders.push({ to: to.seq, from: from?.seq ?? null, t });
  }
}

class ManualScheduler implements FrameScheduler {
  private next = 1;
  private readonly pending = new Map<number, (now: number) => void>();
  now = 0;
  request(cb: (now: number) => void): number {
    const h = this.next++;
    this.pending.set(h, cb);
    return h;
  }
  cancel(h: number): void {
    this.pending.delete(h);
  }
  get queued(): number {
    return this.pending.size;
  }
  advance(ms: number): void {
    this.now += ms;
    const due = [...this.pending.values()];
    this.pending.clear();
    for (const cb of due) cb(this.now);
  }
}

describe("the yard stage", () => {
  const run = runs.find((r) => r.id === "bug") ?? runs[0];
  if (run === undefined) throw new Error("no stories");
  const { src, story } = run;

  function setup() {
    const sched = new ManualScheduler();
    const controller = new TracePlaybackController(src.index, sched, { seq: 0, txn: story.focusTxn });
    const focus = new Store<number | null>(null);
    // As RecorderSession.select does: the playhead moves to the selected event, and every view focuses it.
    const select = (seq: number) => {
      controller.seek(seq);
      focus.set(seq);
    };
    const stage = new YardStage(controller, new PaymentModels(src), { focus, select, decoder: src.decoder });
    const spy = new Spy();
    return { controller, stage, spy, sched, focus };
  }

  /** The scene the stage built, and the event of its frame `i`. */
  function frameSeq(spy: Spy, i: number): number {
    return spy.scenes.at(-1)?.all()[i]?.seq ?? 0;
  }

  it("draws nothing until it has a width", () => {
    const { stage, spy } = setup();
    stage.attach(spy);
    expect(spy.scenes).toEqual([null]);
    expect(spy.renders).toHaveLength(0);
    expect(stage.view.get().description).toHaveLength(0);
    expect(stage.view.get().txn).toBe(story.focusTxn);
  });

  it("builds the selected payment's scene for its width and draws the playhead's frame at rest after a seek", () => {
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
    expect(spy.renders.at(-1)).toEqual({ to: target, from: null, t: 1 });
    expect(stage.view.get().description).toBe(scene?.at(target).description);
    expect(stage.view.get().lead).toBe(scene?.lead(target));
  });

  it("tells the event at the playhead even where it shares its frame with an earlier one", () => {
    const { controller, stage, spy } = setup();
    stage.attach(spy);
    stage.resize(890, 1);
    const scene = spy.scenes.at(-1);
    if (scene === null || scene === undefined) throw new Error("no scene");
    const shared = scene.all().find((f, i) => f.seq > 0 && (scene.all()[i + 1]?.seq ?? 0) > f.seq + 1);
    if (shared === undefined) throw new Error("no event without a frame");
    controller.seek(shared.seq);
    const description = stage.view.get().description;
    controller.seek(shared.seq + 1);
    // The same frame, so the same picture; a new lead for the new event.
    expect(stage.view.get().description).toBe(description);
    expect(stage.view.get().lead).toBe(`Event ${String(shared.seq + 1)} does not change the yard; it shows the picture after event ${String(shared.seq)}.`);
  });

  it("moves to the next frame from the controller's frame loop, then rests on it", () => {
    const { controller, stage, spy, sched } = setup();
    stage.attach(spy);
    stage.resize(890, 1);
    const a = frameSeq(spy, 3);
    const b = frameSeq(spy, 4);
    controller.seek(a);
    const drawn = spy.renders.length;
    controller.seek(b);
    // The new frame's text alternative is published at once; the move is drawn on the loop's frames.
    expect(stage.view.get().description).toBe(spy.scenes.at(-1)?.at(b).description);
    expect(spy.renders).toHaveLength(drawn);
    sched.advance(16);
    expect(spy.renders.at(-1)).toEqual({ to: b, from: a, t: 0 });
    sched.advance(MOTION_MS / 2);
    expect(spy.renders.at(-1)?.t).toBeCloseTo(0.5);
    sched.advance(MOTION_MS);
    expect(spy.renders.at(-1)).toEqual({ to: b, from: null, t: 1 });
    expect(sched.queued).toBe(0);
  });

  it("steps without travel under reduced motion, on a seek back, and on a long jump", () => {
    const { controller, stage, spy, sched } = setup();
    stage.attach(spy);
    stage.resize(890, 1);
    stage.setMotion(false);
    controller.seek(frameSeq(spy, 3));
    controller.seek(frameSeq(spy, 4));
    expect(spy.renders.at(-1)).toEqual({ to: frameSeq(spy, 4), from: null, t: 1 });
    const drawn = spy.renders.length;
    // The loop runs a frame for the stage and stops: nothing moves.
    sched.advance(16);
    expect(sched.queued).toBe(0);
    expect(spy.renders).toHaveLength(drawn);
    stage.setMotion(true);
    controller.seek(frameSeq(spy, 2));
    expect(spy.renders.at(-1)).toEqual({ to: frameSeq(spy, 2), from: null, t: 1 });
    controller.seek(frameSeq(spy, 2 + MAX_MOTION_FRAMES + 1));
    expect(spy.renders.at(-1)).toEqual({ to: frameSeq(spy, 2 + MAX_MOTION_FRAMES + 1), from: null, t: 1 });
    sched.advance(16);
    expect(spy.renders.every((r) => r.from === null)).toBe(true);
    // Turning motion off halfway through a move ends it on the new frame.
    controller.seek(frameSeq(spy, 2 + MAX_MOTION_FRAMES + 2));
    sched.advance(16);
    stage.setMotion(false);
    expect(spy.renders.at(-1)).toEqual({ to: frameSeq(spy, 2 + MAX_MOTION_FRAMES + 2), from: null, t: 1 });
  });

  it("starts the next move where the one in progress was going", () => {
    const { controller, stage, spy, sched } = setup();
    stage.attach(spy);
    stage.resize(890, 1);
    controller.seek(frameSeq(spy, 3));
    controller.seek(frameSeq(spy, 4));
    sched.advance(16);
    controller.seek(frameSeq(spy, 5));
    sched.advance(16);
    expect(spy.renders.at(-1)).toEqual({ to: frameSeq(spy, 5), from: frameSeq(spy, 4), t: 0 });
  });

  it("does not draw again while the frame on screen stays the same", () => {
    const { controller, stage, spy } = setup();
    stage.attach(spy);
    stage.resize(890, 1);
    stage.setMotion(false);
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
    expect(stage.view.get()).toEqual({ txn: null, lead: "", description: [], spots: [], key: null });
    stage.select(10, 10);
    controller.selectTxn(story.focusTxn);
    expect(spy.scenes.at(-1)).not.toBeNull();
  });

  it("redraws on a new palette, and stops drawing once detached", () => {
    const { controller, stage, spy, sched } = setup();
    stage.attach(spy);
    stage.resize(890, 1);
    const before = spy.renders.length;
    stage.setPalette(PALETTE);
    expect(spy.palettes).toBe(1);
    expect(spy.renders.length).toBe(before + 1);
    stage.detach();
    controller.seek(controller.frame.seq + 5);
    sched.advance(16);
    expect(spy.renders.length).toBe(before + 1);
  });

  it("selects the car or the station of the recorder's focus, and focuses what is clicked", () => {
    const { controller, stage, spy, focus } = setup();
    stage.attach(spy);
    stage.resize(890, 1);
    const scene = spy.scenes.at(-1);
    if (scene === null || scene === undefined) throw new Error("no scene");
    const car = scene.model.cars.find((c) => c.end <= src.decoder.length);
    if (car === undefined) throw new Error("no car");
    focus.set(car.send);
    expect(spy.selections.at(-1)).toEqual({ car: car.id, node: null });
    focus.set(car.end);
    expect(spy.selections.at(-1)).toEqual({ car: car.id, node: null });
    // An event that is no car's send or delivery selects its station.
    const other = scene.all().find((f) => f.seq > 0 && !scene.model.cars.some((c) => c.send === f.seq || c.end === f.seq));
    if (other === undefined) throw new Error("no station event");
    focus.set(other.seq);
    expect(spy.selections.at(-1)).toEqual({ car: null, node: src.decoder.node(other.seq) });
    focus.set(null);
    expect(spy.selections.at(-1)).toEqual(NO_SELECTION);

    // A click on a car focuses its send; on a station, the station's latest event at the playhead.
    const mid = scene.all().find((f) => f.cars.length > 0);
    if (mid === undefined) throw new Error("no frame with a car");
    controller.seek(mid.seq);
    const item = mid.cars[0];
    if (item === undefined) throw new Error("no car item");
    stage.select(item.box.x + 1, item.box.y + 1);
    expect(focus.get()).toBe(item.car.send);
    const plate = scene.geometry.plates.find((p) => scene.all().some((f) => f.seq > 0 && f.seq <= mid.seq && src.decoder.node(f.seq) === p.node));
    if (plate === undefined) throw new Error("no plate");
    stage.select(plate.box.x + 1, plate.box.y + 1);
    expect(src.decoder.node(focus.get() ?? 0)).toBe(plate.node);
    expect(focus.get()).toBeLessThanOrEqual(mid.seq);
    // Empty track, or a station with no event yet, selects nothing.
    focus.set(null);
    stage.select(-5, -5);
    controller.seek(0);
    const first = scene.geometry.plates.find((p) => p.node >= 3);
    if (first !== undefined) stage.select(first.box.x + 1, first.box.y + 1);
    expect(focus.get()).toBeNull();
  });

  it("publishes a control for every station and car of the frame, each selecting what a click on it does", () => {
    const { controller, stage, spy, focus } = setup();
    stage.attach(spy);
    stage.resize(890, 1);
    const scene = spy.scenes.at(-1);
    if (scene === null || scene === undefined) throw new Error("no scene");
    const mid = scene.all().find((f) => f.cars.length > 0 && f.seq > 0);
    if (mid === undefined) throw new Error("no frame with a car");
    controller.seek(mid.seq);
    const spots = stage.view.get().spots;
    expect(spots).toBe(mid.spots);
    expect(stage.view.get().key).toBe(scene.geometry.key);
    // The stations in the geometry's order, then the cars, each in the box it is drawn in, each named.
    expect(spots.map((s) => s.box)).toEqual([...scene.geometry.plates.map((p) => p.box), ...mid.cars.map((c) => c.box)]);
    expect(new Set(spots.map((s) => s.key)).size).toBe(spots.length);
    for (const s of spots) expect(s.label).toMatch(/^(Station|Car) \S/);
    // Each name says what activating it does.
    for (const s of spots) expect(s.label).toMatch(s.hit.kind === "car" ? /\. Selects this message and moves the playhead to its send, event \d+\.$/ : /\. Selects the station's latest event of the payment and moves the playhead to it\.$/);
    for (const s of spots) {
      focus.set(null);
      const [x, y] = [s.box.x + 1, s.box.y + 1];
      controller.seek(mid.seq);
      stage.select(x, y);
      const clicked = focus.get();
      focus.set(null);
      controller.seek(mid.seq);
      stage.selectHit(s.hit);
      expect(focus.get(), s.key).toBe(clicked);
    }
  });
});
