import { STORIES, storyUrl } from "../../fixtures/catalog.ts";
import { PaymentModel } from "../../engine/payment/model.ts";
import { CheckpointIndex } from "../../engine/state/checkpoints.ts";
import { TraceIndex } from "../../engine/state/traceIndex.ts";
import { TimelineModel } from "../../engine/timeline/model.ts";
import { BinaryTraceDecoder } from "../../engine/trace/decoder.ts";
import { CanvasYardRenderer, aspectColour, type YardPalette } from "../../engine/yard/renderer.ts";
import { YardScene, type SceneFrame } from "../../engine/yard/scene.ts";
import { canvasLayer, readYardPalette } from "./palette.ts";

export interface YardBenchResult {
  /**
   * canvas: each frame at rest, in order; canvas-motion: the moves between
   * consecutive frames, a frame loop's worth of steps each, as playback draws
   * them; canvas-scrub: frames at rest in a scrubbing order, far jumps
   * included; svg: the SVG drawing of each frame at rest.
   */
  readonly renderer: "canvas" | "canvas-motion" | "canvas-scrub" | "svg";
  readonly frames: number;
  readonly sceneFrames: number;
  /** Mean and 95th percentile time of one frame: the update, then a forced layout and a read of the result. */
  readonly meanMs: number;
  readonly p95Ms: number;
  /** Frames delivered per second while stepping with requestAnimationFrame. */
  readonly fps: number;
}

const WIDTH = 890;
const FRAMES = 300;
/** Animation frames per move: a 360 ms move at 60 fps. */
const MOVE_STEPS = 22;
const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * The yard drawn as SVG, for comparison: the fixed parts once, then per
 * frame a pool of retained elements whose attributes and text are set. It
 * draws the same items as the canvas renderer, with the same palette.
 */
class SvgYard {
  readonly root: SVGSVGElement;
  private readonly dynamic: SVGGElement;
  private readonly rects: SVGRectElement[] = [];
  private readonly texts: SVGTextElement[] = [];
  private readonly circles: SVGCircleElement[] = [];
  private readonly lines: SVGPolylineElement[] = [];
  private used = { rect: 0, text: 0, circle: 0, line: 0 };
  private readonly scene: YardScene;
  private readonly p: YardPalette;

  constructor(scene: YardScene, p: YardPalette) {
    this.scene = scene;
    this.p = p;
    const g = scene.geometry;
    this.root = document.createElementNS(SVG_NS, "svg");
    this.root.setAttribute("width", String(g.width));
    this.root.setAttribute("height", String(g.height));
    this.root.style.fontFamily = p.font;
    this.root.style.fontSize = "10px";
    const bg = this.el("rect", { x: 0, y: 0, width: g.width, height: g.height, fill: p.panel });
    const fixed = document.createElementNS(SVG_NS, "g");
    fixed.append(bg);
    for (const l of g.links) {
      for (const pts of [l.request, l.reply, l.loopTrack]) {
        if (pts.length > 0) fixed.append(this.el("polyline", { points: pts.map((q) => `${String(q.x)},${String(q.y)}`).join(" "), stroke: p.trackOff, fill: "none", "stroke-width": 2 }));
      }
    }
    for (const t of scene.fixed) {
      fixed.append(this.el("rect", { x: t.box.x, y: t.box.y, width: t.box.w, height: t.box.h, fill: t.kind === "plate" ? p.plate : p.panel }));
      t.lines.forEach((line, i) => {
        const tx = this.el("text", { x: t.box.x + 3, y: t.box.y + 10 + i * 12, fill: p.muted });
        tx.textContent = line;
        fixed.append(tx);
      });
    }
    this.dynamic = document.createElementNS(SVG_NS, "g");
    this.root.append(fixed, this.dynamic);
  }

  private el<K extends "rect" | "text" | "circle" | "polyline">(name: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
    const e = document.createElementNS(SVG_NS, name);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
    return e;
  }

  private take<T extends SVGElement>(pool: T[], kind: keyof SvgYard["used"], make: () => T): T {
    const i = this.used[kind]++;
    let e = pool[i];
    if (e === undefined) {
      e = make();
      pool.push(e);
      this.dynamic.append(e);
    }
    e.style.display = "";
    return e;
  }

  render(f: SceneFrame): void {
    const p = this.p;
    const g = this.scene.geometry;
    this.used = { rect: 0, text: 0, circle: 0, line: 0 };
    g.links.forEach((l, i) => {
      const s = f.links[i];
      if (s === undefined) return;
      for (const [on, pts] of [
        [s.requestLit, l.request],
        [s.replyLit, l.reply],
      ] as const) {
        if (!on) continue;
        const e = this.take(this.lines, "line", () => this.el("polyline", { fill: "none", "stroke-width": 3 }));
        e.setAttribute("points", pts.map((q) => `${String(q.x)},${String(q.y)}`).join(" "));
        e.setAttribute("stroke", s.isolated ? p.danger : p.trackOn);
      }
    });
    const text = (x: number, y: number, line: string, fill: string) => {
      const e = this.take(this.texts, "text", () => this.el("text", {}));
      e.setAttribute("x", String(x));
      e.setAttribute("y", String(y));
      e.setAttribute("fill", fill);
      e.textContent = line;
    };
    for (const s of f.signals) {
      const c = this.take(this.circles, "circle", () => this.el("circle", { r: 4 }));
      c.setAttribute("cx", String(s.box.x + 5));
      c.setAttribute("cy", String(s.box.y + s.box.h / 2));
      c.setAttribute("fill", aspectColour(p, s.aspect));
      text(s.box.x + 14, s.box.y + 11, s.name, aspectColour(p, s.aspect));
    }
    for (const t of f.texts) t.lines.forEach((line, i) => { text(t.box.x, t.box.y + 10 + i * 12, line, p.text); });
    for (const c of f.cars) {
      const r = this.take(this.rects, "rect", () => this.el("rect", {}));
      r.setAttribute("x", String(c.box.x));
      r.setAttribute("y", String(c.box.y));
      r.setAttribute("width", String(c.box.w));
      r.setAttribute("height", String(c.box.h));
      r.setAttribute("fill", c.phase === "lost" ? p.panel : p.car);
      c.lines.forEach((line, i) => { text(c.box.x + 6, c.box.y + 12 + i * 12, line, p.carText); });
    }
    for (const [pool, n] of [
      [this.rects, this.used.rect],
      [this.texts, this.used.text],
      [this.circles, this.used.circle],
      [this.lines, this.used.line],
    ] as const) {
      for (let i = n; i < pool.length; i++) {
        const e = pool[i];
        if (e !== undefined) e.style.display = "none";
      }
    }
  }
}

async function bugScene(): Promise<YardScene> {
  const story = STORIES.find((s) => s.id === "bug");
  if (story === undefined) throw new Error("no bug story");
  const buf = await (await fetch(storyUrl(story))).arrayBuffer();
  const d = new BinaryTraceDecoder(buf);
  const model = new PaymentModel({ decoder: d, index: new TraceIndex(d), model: new TimelineModel(d), checkpoints: new CheckpointIndex(d) }, story.focusTxn);
  return new YardScene(model, WIDTH);
}

/** Calls `draw` with 0, 1, 2, ..., one per animation frame, timing it and what it forces the browser to do. */
async function time(renderer: YardBenchResult["renderer"], frames: readonly SceneFrame[], draw: (n: number) => void): Promise<YardBenchResult> {
  const times: number[] = [];
  let n = 0;
  const start = performance.now();
  await new Promise<void>((resolve) => {
    const tick = () => {
      const i = n;
      n++;
      const t0 = performance.now();
      draw(i);
      times.push(performance.now() - t0);
      if (n < FRAMES) requestAnimationFrame(tick);
      else resolve();
    };
    requestAnimationFrame(tick);
  });
  const elapsed = performance.now() - start;
  const sorted = [...times].sort((a, b) => a - b);
  return {
    renderer,
    frames: FRAMES,
    sceneFrames: frames.length,
    meanMs: times.reduce((a, b) => a + b, 0) / times.length,
    p95Ms: sorted[Math.floor(sorted.length * 0.95)] ?? 0,
    fps: (FRAMES * 1000) / elapsed,
  };
}

/**
 * Draws every frame of the bug story's yard with the canvas renderer, at
 * rest, moving, and scrubbing, and with an SVG drawing of the same items,
 * and reports the per-frame cost of each.
 * Opened with ?bench=yard.
 */
export async function runYardBench(host: HTMLElement): Promise<YardBenchResult[]> {
  const scene = await bugScene();
  const frames = scene.all();
  const palette = readYardPalette();

  const canvas = document.createElement("canvas");
  host.append(canvas);
  const ctx = canvas.getContext("2d");
  if (ctx === null) throw new Error("no 2d context");
  const r = new CanvasYardRenderer(ctx, canvasLayer());
  r.setScene(scene);
  r.setPalette(palette);
  r.resize(WIDTH, scene.geometry.height, window.devicePixelRatio || 1);
  const at = (i: number): SceneFrame | undefined => frames[((i % frames.length) + frames.length) % frames.length];
  // Reading a pixel forces the canvas to finish drawing each frame.
  const onCanvas = await time("canvas", frames, (i) => {
    const f = at(i);
    if (f !== undefined) r.render(f, null, 1);
    ctx.getImageData(0, 0, 1, 1);
  });
  const moving = await time("canvas-motion", frames, (i) => {
    const k = Math.floor(i / MOVE_STEPS);
    const from = at(k);
    const to = at(k + 1);
    if (from !== undefined && to !== undefined) r.render(to, from, ((i % MOVE_STEPS) + 1) / MOVE_STEPS);
    ctx.getImageData(0, 0, 1, 1);
  });
  // A scrub runs forward and back in strides of up to a fifth of the payment, as a dragged thumb does.
  const scrubbing = await time("canvas-scrub", frames, (i) => {
    const f = at(Math.round(((Math.sin(i / 7) + 1) / 2) * (frames.length - 1)) + (i % 3));
    if (f !== undefined) r.render(f, null, 1);
    ctx.getImageData(0, 0, 1, 1);
  });
  canvas.remove();

  const svg = new SvgYard(scene, palette);
  host.append(svg.root);
  const inSvg = await time("svg", frames, (i) => {
    const f = at(i);
    if (f !== undefined) svg.render(f);
    // Reading a box forces style and layout of this frame.
    svg.root.getBBox();
  });
  return [onCanvas, moving, scrubbing, inSvg];
}

export function mount(root: HTMLElement): void {
  root.innerHTML = "";
  const host = document.createElement("div");
  const out = document.createElement("pre");
  out.id = "bench-result";
  out.textContent = "running";
  root.append(host, out);
  runYardBench(host).then(
    (r) => {
      out.textContent = JSON.stringify(r);
    },
    (e: unknown) => {
      out.textContent = JSON.stringify({ error: String(e) });
    },
  );
}
