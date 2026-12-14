import type { Aspect } from "../payment/types.ts";
import type { Box } from "../timeline/labels.ts";
import { FONT_PX, LINE_PX, type Point, type YardGeometry } from "./geometry.ts";
import type { CarItem, SceneFrame, TextItem, Tone, YardScene } from "./scene.ts";

/** The yard's colours and face, read from the design tokens of the active theme (src/ui/yard/palette.ts). */
export interface YardPalette {
  readonly panel: string;
  readonly plate: string;
  readonly text: string;
  readonly muted: string;
  readonly trackOff: string;
  readonly trackOn: string;
  readonly lampOff: string;
  readonly clear: string;
  readonly caution: string;
  readonly danger: string;
  readonly reversed: string;
  readonly car: string;
  readonly carText: string;
  readonly dim: string;
  readonly font: string;
}

/** Draws a yard scene. A new way of drawing the yard is a new implementation of this interface. */
export interface YardRenderer {
  resize(cssWidth: number, cssHeight: number, dpr: number): void;
  setScene(scene: YardScene | null): void;
  setPalette(palette: YardPalette): void;
  /** Draws the scene at event `seq`. */
  render(seq: number): void;
}

/** A canvas the renderer can draw into and then copy from: the layer that holds the yard's fixed parts. */
export interface Layer {
  readonly ctx: CanvasRenderingContext2D;
  readonly image: CanvasImageSource;
  resize(width: number, height: number): void;
}

const TRACK_W = 2;
const LIT_W = 3;
const LAMP_R = 4;
const PAD = 6;
const NO_DASH: number[] = [];
const DASH: number[] = [4, 3];
const LOCK_W = 8;
/** The arrowhead that shows a car's direction: this far beyond the car's leading edge, and as wide each side. */
const HEAD = 5;

/**
 * Draws the yard on a 2D canvas. The fixed parts (panel, track, nameplates,
 * the switch's route) are drawn once per scene, size, and palette into a
 * layer and copied each frame; a frame draws only what changes, from the
 * scene frame's precomputed items, and allocates nothing.
 */
export class CanvasYardRenderer implements YardRenderer {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly layer: Layer;
  private scene: YardScene | null = null;
  private palette: YardPalette | null = null;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private fixedValid = false;
  private font = "";
  private bold = "";

  constructor(ctx: CanvasRenderingContext2D, layer: Layer) {
    this.ctx = ctx;
    this.layer = layer;
  }

  resize(cssWidth: number, cssHeight: number, dpr: number): void {
    if (cssWidth === this.width && cssHeight === this.height && dpr === this.dpr) return;
    this.width = cssWidth;
    this.height = cssHeight;
    this.dpr = dpr;
    const c = this.ctx.canvas;
    c.width = Math.round(cssWidth * dpr);
    c.height = Math.round(cssHeight * dpr);
    c.style.width = `${String(cssWidth)}px`;
    c.style.height = `${String(cssHeight)}px`;
    this.layer.resize(c.width, c.height);
    this.fixedValid = false;
  }

  setScene(scene: YardScene | null): void {
    this.scene = scene;
    this.fixedValid = false;
  }

  setPalette(palette: YardPalette): void {
    this.palette = palette;
    this.font = `${String(FONT_PX)}px ${palette.font}`;
    this.bold = `600 ${String(FONT_PX)}px ${palette.font}`;
    this.fixedValid = false;
  }

  render(seq: number): void {
    const p = this.palette;
    // An empty canvas (no payment selected) has nothing to draw, and drawImage refuses an empty layer.
    if (p === null || this.width === 0 || this.height === 0) return;
    const ctx = this.ctx;
    if (!this.fixedValid) {
      this.drawFixed(this.layer.ctx, p);
      this.fixedValid = true;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.layer.image, 0, 0);
    const scene = this.scene;
    if (scene === null) return;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const f = scene.at(seq);
    const g = scene.geometry;
    this.drawLinks(ctx, p, g, f, false);
    this.drawRoute(ctx, p, g, f);
    this.drawPlates(ctx, p, g, f);
    for (const s of f.signals) this.lamp(ctx, p, s.box, s.aspect, s.name);
    for (const t of f.texts) if (t.kind !== "alarm") this.text(ctx, p, t);
    if (f.alarm) {
      // Everything so far dims; the violation's route, its car, and the alarm are drawn over the veil.
      ctx.fillStyle = p.dim;
      ctx.fillRect(0, 0, this.width, this.height);
      this.drawLinks(ctx, p, g, f, true);
      for (const s of f.signals) if (s.lift) this.lamp(ctx, p, s.box, s.aspect, s.name);
      for (const t of f.texts) {
        if (t.kind === "alarm") this.alarmBox(ctx, p, t);
        else if (t.lift) this.text(ctx, p, t);
      }
    }
    // Cars last: under a violation only the cars of its route are left, and they stand over the veil.
    for (const c of f.cars) this.car(ctx, p, c);
  }

  private drawFixed(ctx: CanvasRenderingContext2D, p: YardPalette): void {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = p.panel;
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    const scene = this.scene;
    if (scene === null) return;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const g = scene.geometry;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (const l of g.links) {
      this.line(ctx, l.request, p.trackOff, TRACK_W);
      this.line(ctx, l.reply, p.trackOff, TRACK_W);
      if (l.loopTrack.length > 0) this.line(ctx, l.loopTrack, p.trackOff, TRACK_W);
    }
    for (const e of g.junction.edges) this.segment(ctx, e.from, e.to, p.trackOff, TRACK_W);
    for (const t of scene.fixed) {
      if (t.kind === "plate") {
        ctx.fillStyle = p.plate;
        ctx.fillRect(t.box.x, t.box.y, t.box.w, t.box.h);
        ctx.strokeStyle = p.trackOff;
        ctx.lineWidth = 1;
        ctx.strokeRect(t.box.x + 0.5, t.box.y + 0.5, t.box.w - 1, t.box.h - 1);
        this.lines(ctx, t.lines, t.box.x + PAD, t.box.y + 3, p.text, p.muted);
      } else {
        ctx.fillStyle = p.panel;
        ctx.fillRect(t.box.x, t.box.y, t.box.w, t.box.h);
        this.lines(ctx, t.lines, t.box.x + 3, t.box.y + 1, p.muted, p.muted);
      }
    }
  }

  private drawLinks(ctx: CanvasRenderingContext2D, p: YardPalette, g: YardGeometry, f: SceneFrame, isolated: boolean): void {
    for (let i = 0; i < g.links.length; i++) {
      const l = g.links[i];
      const s = f.links[i];
      if (l === undefined || s?.isolated !== isolated) continue;
      if (s.requestLit || isolated) this.line(ctx, l.request, isolated ? p.danger : p.trackOn, LIT_W);
      if (s.replyLit || isolated) this.line(ctx, l.reply, isolated ? p.danger : p.trackOn, LIT_W);
      if (s.guard !== null) this.disc(ctx, s.guard.x, s.guard.y, LAMP_R, p.caution);
      if (s.blocked) this.cross(ctx, l.track, p.danger);
      if (s.refused) {
        ctx.fillStyle = p.reversed;
        ctx.fillRect(l.buffer.x - 3, l.buffer.y - 6, 6, 12);
      }
    }
  }

  private drawRoute(ctx: CanvasRenderingContext2D, p: YardPalette, g: YardGeometry, f: SceneFrame): void {
    const j = g.junction;
    for (let i = 0; i < j.edges.length; i++) {
      if (f.route.lit[i] !== true) continue;
      const e = j.edges[i];
      if (e !== undefined) this.segment(ctx, e.from, e.to, p.trackOn, LIT_W);
    }
    for (const n of j.nodes) {
      const on = n.state === f.route.state;
      ctx.fillStyle = on ? p.plate : p.panel;
      ctx.fillRect(n.box.x, n.box.y, n.box.w, n.box.h);
      const tone = on ? aspectColour(p, f.route.aspect) : p.muted;
      if (on) {
        ctx.strokeStyle = tone;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(n.box.x - 1, n.box.y - 1, n.box.w + 2, n.box.h + 2);
      }
      this.lines(ctx, n.lines, n.box.x + 3, n.box.y + 1, on ? p.text : p.muted, on ? p.text : p.muted);
    }
  }

  private drawPlates(ctx: CanvasRenderingContext2D, p: YardPalette, g: YardGeometry, f: SceneFrame): void {
    for (let i = 0; i < g.plates.length; i++) {
      const pg = g.plates[i];
      const s = f.plates[i];
      if (pg === undefined || s === undefined) continue;
      if (s.down) {
        ctx.fillStyle = p.dim;
        ctx.fillRect(pg.box.x, pg.box.y, pg.box.w, pg.box.h);
      }
      if (s.committing) {
        // The lock, closed: the step's state is durable before any car leaves.
        const x = pg.lock.x - LOCK_W - 2;
        const y = pg.lock.y + 2;
        ctx.fillStyle = p.caution;
        ctx.fillRect(x, y + 4, LOCK_W, 6);
        ctx.strokeStyle = p.caution;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(x + 2, y, LOCK_W - 4, 5);
      }
    }
  }

  private car(ctx: CanvasRenderingContext2D, p: YardPalette, c: CarItem): void {
    const b = c.box;
    const lost = c.phase === "lost";
    ctx.setLineDash(lost ? DASH : NO_DASH);
    ctx.fillStyle = lost ? p.panel : p.car;
    ctx.fillRect(b.x, b.y, b.w, b.h);
    if (lost || c.offending || c.onLoop) {
      ctx.strokeStyle = lost || c.offending ? p.danger : p.caution;
      ctx.lineWidth = c.offending ? 3 : 1.5;
      ctx.strokeRect(b.x - 0.5, b.y - 0.5, b.w + 1, b.h + 1);
    }
    ctx.setLineDash(NO_DASH);
    const ink = lost ? p.muted : p.carText;
    this.lines(ctx, c.lines, b.x + PAD, b.y + 2, ink, ink);
    // Direction of travel: an arrowhead just outside the leading edge, in the gap before the next place.
    const cx = b.x + b.w / 2 + (c.dx * b.w) / 2;
    const cy = b.y + b.h / 2 + (c.dy * b.h) / 2;
    ctx.fillStyle = lost ? p.muted : p.trackOn;
    ctx.beginPath();
    ctx.moveTo(cx + c.dx * HEAD, cy + c.dy * HEAD);
    ctx.lineTo(cx - c.dy * HEAD, cy + c.dx * HEAD);
    ctx.lineTo(cx + c.dy * HEAD, cy - c.dx * HEAD);
    ctx.closePath();
    ctx.fill();
  }

  private lamp(ctx: CanvasRenderingContext2D, p: YardPalette, b: Box, aspect: Aspect, name: string): void {
    const y = b.y + b.h / 2;
    this.disc(ctx, b.x + LAMP_R + 1, y, LAMP_R, aspect === "dark" ? p.lampOff : aspectColour(p, aspect));
    ctx.font = this.font;
    ctx.textBaseline = "top";
    ctx.fillStyle = aspect === "dark" ? p.muted : aspectColour(p, aspect);
    ctx.fillText(name, b.x + 2 * LAMP_R + 6, b.y + 2);
  }

  private text(ctx: CanvasRenderingContext2D, p: YardPalette, t: TextItem): void {
    const colour = toneColour(p, t.tone);
    this.lines(ctx, t.lines, t.box.x, t.box.y + 1, t.kind === "manifest" ? p.muted : colour, colour);
  }

  private alarmBox(ctx: CanvasRenderingContext2D, p: YardPalette, t: TextItem): void {
    ctx.fillStyle = p.panel;
    ctx.fillRect(t.box.x, t.box.y, t.box.w, t.box.h);
    ctx.strokeStyle = p.danger;
    ctx.lineWidth = 2;
    ctx.strokeRect(t.box.x + 1, t.box.y + 1, t.box.w - 2, t.box.h - 2);
    this.lines(ctx, t.lines, t.box.x + PAD, t.box.y + 4, p.danger, p.text);
  }

  /** Writes lines from (x, y): the first in `first` (bold), the rest in `rest`. */
  private lines(ctx: CanvasRenderingContext2D, lines: readonly string[], x: number, y: number, first: string, rest: string): void {
    ctx.textBaseline = "top";
    for (let i = 0; i < lines.length; i++) {
      ctx.font = i === 0 ? this.bold : this.font;
      ctx.fillStyle = i === 0 ? first : rest;
      ctx.fillText(lines[i] ?? "", x, y + i * LINE_PX);
    }
  }

  private line(ctx: CanvasRenderingContext2D, pts: readonly Point[], colour: string, width: number): void {
    ctx.strokeStyle = colour;
    ctx.lineWidth = width;
    ctx.beginPath();
    let first = true;
    for (const q of pts) {
      if (first) ctx.moveTo(q.x, q.y);
      else ctx.lineTo(q.x, q.y);
      first = false;
    }
    ctx.stroke();
  }

  private segment(ctx: CanvasRenderingContext2D, a: Point, b: Point, colour: string, width: number): void {
    ctx.strokeStyle = colour;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }

  private disc(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, colour: string): void {
    ctx.fillStyle = colour;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  /** A cross at the middle of a link's track: the section is blocked. */
  private cross(ctx: CanvasRenderingContext2D, track: readonly Point[], colour: string): void {
    const a = track[0];
    const b = track[track.length - 1];
    if (a === undefined || b === undefined) return;
    const x = (a.x + b.x) / 2;
    const y = (a.y + b.y) / 2;
    ctx.strokeStyle = colour;
    ctx.lineWidth = LIT_W;
    ctx.beginPath();
    ctx.moveTo(x - 7, y - 7);
    ctx.lineTo(x + 7, y + 7);
    ctx.moveTo(x + 7, y - 7);
    ctx.lineTo(x - 7, y + 7);
    ctx.stroke();
  }
}

export function aspectColour(p: YardPalette, a: Aspect): string {
  switch (a) {
    case "clear":
      return p.clear;
    case "caution":
      return p.caution;
    case "danger":
      return p.danger;
    case "reversed":
      return p.reversed;
    case "dark":
      return p.lampOff;
  }
}

function toneColour(p: YardPalette, t: Tone): string {
  if (t === "text") return p.text;
  if (t === "muted") return p.muted;
  return aspectColour(p, t);
}
