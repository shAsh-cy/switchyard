import type { Aspect } from "../payment/types.ts";
import type { Box } from "../geometry.ts";
import { CAR_PAD, CLAMP_HALF, CLAMP_LOCK, FONT_PX, LINE_PX, type LinkGeo, type Point, type YardGeometry } from "./geometry.ts";
import { bladeTip, clamp01, ease, enterPose, leavePose, lockClosure, movePose, newPose, reachedBy, restPose, shown, type CarPose, type Ends } from "./motion.ts";
import type { CarItem, Clamp, SceneFrame, TextItem, Tone, YardScene } from "./scene.ts";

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
  /** The ring around the car or station selected in the yard or the train graph. */
  readonly select: string;
  readonly font: string;
}

/** The car (by PaymentModel.cars index) and the station (by node) selected, shared with the train graph. */
export interface YardSelection {
  readonly car: number | null;
  readonly node: number | null;
}

export const NO_SELECTION: YardSelection = { car: null, node: null };

/** Draws a yard scene. A new way of drawing the yard is a new implementation of this interface. */
export interface YardRenderer {
  resize(cssWidth: number, cssHeight: number, dpr: number): void;
  setScene(scene: YardScene | null): void;
  setPalette(palette: YardPalette): void;
  setSelection(selection: YardSelection): void;
  /**
   * Draws the move from frame `from` to frame `to`, `t` of the way (0 to 1),
   * or `to` at rest when `from` is null.
   */
  render(to: SceneFrame, from: SceneFrame | null, t: number): void;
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
/** The buffer stop's bar, across both sections: thick enough to read as a barrier at a glance. */
const BAR_W = 6;
/** How far a lock's shackle stands open above its body. */
const SHACKLE_LIFT = 4;
/** The arrowhead that shows a car's direction: this far beyond the car's leading edge, and as wide each side. */
const HEAD = 5;
const SELECT_GAP = 3;

/**
 * Draws the yard on a 2D canvas. The fixed parts (panel, track, nameplates,
 * the switch's route) are drawn once per scene, size, and palette into a
 * layer and copied each frame; a frame draws only what changes, from the
 * scene frames' precomputed items and the pure motion functions, and
 * allocates nothing.
 */
export class CanvasYardRenderer implements YardRenderer {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly layer: Layer;
  private scene: YardScene | null = null;
  private palette: YardPalette | null = null;
  private selection: YardSelection = NO_SELECTION;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private fixedValid = false;
  private font = "";
  private bold = "";
  /** The switch's states on the route, in the junction's own size (JunctionGeo.fontPx). */
  private routeBold = "";
  /** Per scene: each link's ends for a request (index 2 * link) and a reply (2 * link + 1), and each plate's index by node. */
  private ends: Ends[] = [];
  private plateOf = new Map<number, number>();
  private readonly pose: CarPose = newPose();
  private readonly tip = { x: 0, y: 0 };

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
    const g = scene?.geometry;
    this.ends = (g?.links ?? []).flatMap((l) => [
      { from: l.upEnd, to: l.downEnd },
      { from: l.downEnd, to: l.upEnd },
    ]);
    this.plateOf = new Map((g?.plates ?? []).map((pg, i) => [pg.node, i]));
    const face = this.palette?.font ?? "";
    this.routeBold = `600 ${String(g?.junction.fontPx ?? FONT_PX)}px ${face}`;
  }

  setPalette(palette: YardPalette): void {
    this.palette = palette;
    this.font = `${String(FONT_PX)}px ${palette.font}`;
    this.bold = `600 ${String(FONT_PX)}px ${palette.font}`;
    this.routeBold = `600 ${String(this.scene?.geometry.junction.fontPx ?? FONT_PX)}px ${palette.font}`;
    this.fixedValid = false;
  }

  setSelection(selection: YardSelection): void {
    this.selection = selection;
  }

  render(to: SceneFrame, from: SceneFrame | null, t: number): void {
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
    const a = from ?? to;
    const k = from === null ? 1 : clamp01(t);
    const g = scene.geometry;
    this.drawLinks(ctx, p, g, a, to, k, false);
    this.drawRoute(ctx, p, g, a, to, k);
    this.drawPlates(ctx, p, g, a, to, k);
    for (let i = 0; i < to.signals.length; i++) {
      const s = to.signals[i];
      if (s !== undefined) this.lamp(ctx, p, s.box, a.signals[i]?.aspect ?? s.aspect, s.aspect, ease(k), s.name);
    }
    for (const t2 of to.texts) if (t2.kind !== "alarm") this.text(ctx, p, t2);
    const veil = shown(a.alarm, to.alarm, ease(k));
    if (veil > 0) {
      // Everything so far dims; the violation's route, its car, and the alarm are drawn over the veil.
      ctx.globalAlpha = veil;
      ctx.fillStyle = p.dim;
      ctx.fillRect(0, 0, this.width, this.height);
      ctx.globalAlpha = 1;
      this.drawLinks(ctx, p, g, a, to, k, true);
      // A buffer stop left open is the bug's cause: it stays drawn over the veil wherever it is.
      for (let i = 0; i < g.links.length; i++) {
        const l = g.links[i];
        const s = to.links[i];
        if (l !== undefined && s !== undefined && !s.isolated && s.clamp === "open") this.clamp(ctx, p, l, a.links[i]?.clamp ?? s.clamp, s.clamp, ease(k));
      }
      for (let i = 0; i < to.signals.length; i++) {
        const s = to.signals[i];
        if (s?.lift === true) this.lamp(ctx, p, s.box, a.signals[i]?.aspect ?? s.aspect, s.aspect, ease(k), s.name);
      }
      for (const t2 of to.texts) {
        if (t2.kind === "alarm") this.alarmBox(ctx, p, t2, veil);
        else if (t2.lift) this.text(ctx, p, t2);
      }
    }
    // Cars last: under a violation only the cars of its route are left, and they stand over the veil.
    this.drawCars(ctx, p, a, to, from === null ? 1 : k, from !== null);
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
        this.routeName(ctx, t.lines[0] ?? "", t.box, p.muted);
      }
    }
  }

  private drawLinks(ctx: CanvasRenderingContext2D, p: YardPalette, g: YardGeometry, a: SceneFrame, f: SceneFrame, k: number, isolated: boolean): void {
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
      this.clamp(ctx, p, l, a.links[i]?.clamp ?? s.clamp, s.clamp, ease(k));
    }
  }

  /**
   * The clamp at a link's buffer stop: a bar across both sections, clamped
   * and locked (solid, with its lock) while a tombstone stands, left open
   * (dashed) where a cancel was answered without one. Going on, the clamp
   * swings across the sections.
   */
  private clamp(ctx: CanvasRenderingContext2D, p: YardPalette, l: LinkGeo, before: Clamp, after: Clamp, e: number): void {
    const state = after === "none" ? before : after;
    if (state === "none") return;
    const amount = before === after ? 1 : after === "none" ? 1 - e : e;
    if (amount <= 0) return;
    const { at, ux, uy } = l.clamp;
    const cx = at.x;
    const cy = at.y;
    const half = CLAMP_HALF * amount;
    const colour = state === "locked" ? p.reversed : p.danger;
    ctx.strokeStyle = colour;
    ctx.lineWidth = BAR_W;
    ctx.lineCap = "butt";
    ctx.setLineDash(state === "locked" ? NO_DASH : DASH);
    ctx.beginPath();
    ctx.moveTo(cx + uy * half, cy - ux * half);
    ctx.lineTo(cx - uy * half, cy + ux * half);
    ctx.stroke();
    ctx.setLineDash(NO_DASH);
    ctx.lineCap = "round";
    if (state === "locked") {
      ctx.globalAlpha = amount;
      this.padlock(ctx, colour, cx + uy * half, cy - ux * half);
      ctx.globalAlpha = 1;
    }
  }

  /** A closed padlock centred on (x, y), inside a CLAMP_LOCK square: a shackle over a solid body. */
  private padlock(ctx: CanvasRenderingContext2D, colour: string, x: number, y: number): void {
    const s = CLAMP_LOCK;
    const body = s * 0.6;
    ctx.fillStyle = colour;
    ctx.fillRect(x - s / 2, y + s / 2 - body, s, body);
    ctx.strokeStyle = colour;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(x, y + s / 2 - body, s * 0.28, Math.PI, 0);
    ctx.stroke();
  }

  private drawRoute(ctx: CanvasRenderingContext2D, p: YardPalette, g: YardGeometry, a: SceneFrame, f: SceneFrame, k: number): void {
    const j = g.junction;
    for (let i = 0; i < j.edges.length; i++) {
      if (f.route.lit[i] !== true) continue;
      const e = j.edges[i];
      if (e === undefined) continue;
      // A transition the switch takes at this event: the blade swings from its state onto the next.
      const tip = a.route.lit[i] === true ? e.to : bladeTip(e.from, e.to, k, this.tip);
      this.segment(ctx, e.from, tip, p.trackOn, LIT_W);
    }
    const moved = a.route.state !== f.route.state;
    for (const n of j.nodes) {
      const on = n.state === f.route.state;
      const was = moved && n.state === a.route.state;
      ctx.fillStyle = on ? p.plate : p.panel;
      ctx.fillRect(n.box.x, n.box.y, n.box.w, n.box.h);
      if (on || was) {
        ctx.globalAlpha = on ? (moved ? ease(k) : 1) : 1 - ease(k);
        ctx.strokeStyle = aspectColour(p, on ? f.route.aspect : a.route.aspect);
        ctx.lineWidth = 1.5;
        ctx.strokeRect(n.box.x - 1, n.box.y - 1, n.box.w + 2, n.box.h + 2);
        ctx.globalAlpha = 1;
      }
      this.routeName(ctx, n.lines[0] ?? "", n.box, on ? p.text : p.muted);
    }
  }

  private drawPlates(ctx: CanvasRenderingContext2D, p: YardPalette, g: YardGeometry, a: SceneFrame, f: SceneFrame, k: number): void {
    for (let i = 0; i < g.plates.length; i++) {
      const pg = g.plates[i];
      const s = f.plates[i];
      if (pg === undefined || s === undefined) continue;
      const was = a.plates[i] ?? s;
      // A station that crashes goes dark; one that restarts lights up again.
      const dark = shown(was.down, s.down, ease(k));
      if (dark > 0) {
        ctx.globalAlpha = dark;
        ctx.fillStyle = p.dim;
        ctx.fillRect(pg.box.x, pg.box.y, pg.box.w, pg.box.h);
        ctx.globalAlpha = 1;
      }
      const closed = lockClosure(was.committing, s.committing, k);
      if (closed > 0) {
        // The lock closes on a commit: the step's state is durable before any car leaves.
        const x = pg.lock.x - LOCK_W - 2;
        const y = pg.lock.y + 2;
        ctx.globalAlpha = clamp01(closed * 2);
        ctx.fillStyle = p.caution;
        ctx.fillRect(x, y + 4, LOCK_W, 6);
        ctx.strokeStyle = p.caution;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(x + 2, y - (1 - closed) * SHACKLE_LIFT, LOCK_W - 4, 5);
        ctx.globalAlpha = 1;
      }
      if (this.selection.node === pg.node) this.ring(ctx, p, pg.box);
    }
  }

  /** The cars of `f`, each moved from where it was in `a`; and the cars of `a` gone in `f`, leaving. */
  private drawCars(ctx: CanvasRenderingContext2D, p: YardPalette, a: SceneFrame, f: SceneFrame, k: number, moving: boolean): void {
    const pose = this.pose;
    for (const c of f.cars) {
      if (!moving) restPose(c, pose);
      else {
        const before = find(a, c.car.id);
        if (before !== null) movePose(before, c, k, pose);
        else enterPose(c, this.endsOf(c), k, this.waitsForLock(a, f, c), pose);
      }
      this.car(ctx, p, c, pose);
    }
    if (!moving || k >= 1) return;
    for (const c of a.cars) if (find(f, c.car.id) === null) this.car(ctx, p, c, leavePose(c, reachedBy(c, f.seq), this.endsOf(c), k, pose));
  }

  private endsOf(c: CarItem): Ends {
    return this.ends[2 * c.car.link + (c.car.kind === "request" ? 0 : 1)] ?? FALLBACK_ENDS;
  }

  /** A car leaves a station that commits in this step only once the station's lock has closed. */
  private waitsForLock(a: SceneFrame, f: SceneFrame, c: CarItem): boolean {
    const i = this.plateOf.get(c.car.from);
    return i !== undefined && f.plates[i]?.committing === true && a.plates[i]?.committing !== true;
  }

  private car(ctx: CanvasRenderingContext2D, p: YardPalette, c: CarItem, pose: CarPose): void {
    if (pose.alpha <= 0) return;
    const { x, y, w, h } = pose;
    ctx.globalAlpha = pose.alpha;
    ctx.fillStyle = p.car;
    ctx.fillRect(x, y, w, h);
    if (pose.dark > 0) {
      // A lost car goes dark where it was lost: the panel shows through, outlined by a broken line in a neutral
      // colour, since the signal colours belong to signals, points, buffer stops, and the alarm.
      ctx.globalAlpha = pose.alpha * pose.dark;
      ctx.fillStyle = p.panel;
      ctx.fillRect(x, y, w, h);
      ctx.setLineDash(DASH);
      ctx.strokeStyle = p.muted;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x - 0.5, y - 0.5, w + 1, h + 1);
      ctx.setLineDash(NO_DASH);
      ctx.globalAlpha = pose.alpha;
    }
    if (c.offending || c.refused || (c.onLoop && c.phase !== "lost")) {
      // The car that broke an invariant in the alarm's colour; one a tombstone turned back in the buffer stop's; one
      // waiting on the passing loop in a neutral colour.
      ctx.strokeStyle = c.offending ? p.danger : c.refused ? p.reversed : p.muted;
      ctx.lineWidth = c.offending || c.refused ? 3 : 1.5;
      ctx.strokeRect(x - 0.5, y - 0.5, w + 1, h + 1);
    }
    const ink = pose.dark >= 0.5 ? p.muted : p.carText;
    this.lines(ctx, c.lines, x + CAR_PAD, y + 2, ink, ink);
    // Direction of travel: an arrowhead just outside the leading edge, in the gap before the next place.
    const cx = x + w / 2 + (c.dx * w) / 2;
    const cy = y + h / 2 + (c.dy * h) / 2;
    ctx.fillStyle = pose.dark >= 0.5 ? p.muted : p.trackOn;
    ctx.beginPath();
    ctx.moveTo(cx + c.dx * HEAD, cy + c.dy * HEAD);
    ctx.lineTo(cx - c.dy * HEAD, cy + c.dx * HEAD);
    ctx.lineTo(cx + c.dy * HEAD, cy - c.dx * HEAD);
    ctx.closePath();
    ctx.fill();
    if (this.selection.car === c.car.id) this.ringAt(ctx, p, x, y, w, h);
    ctx.globalAlpha = 1;
  }

  private ring(ctx: CanvasRenderingContext2D, p: YardPalette, b: Box): void {
    this.ringAt(ctx, p, b.x, b.y, b.w, b.h);
  }

  private ringAt(ctx: CanvasRenderingContext2D, p: YardPalette, x: number, y: number, w: number, h: number): void {
    ctx.strokeStyle = p.select;
    ctx.lineWidth = 2;
    ctx.strokeRect(x - SELECT_GAP, y - SELECT_GAP, w + 2 * SELECT_GAP, h + 2 * SELECT_GAP);
  }

  /** A signal's lamp, changing from its aspect before to its aspect after, and the state's name beside it. */
  private lamp(ctx: CanvasRenderingContext2D, p: YardPalette, b: Box, before: Aspect, after: Aspect, e: number, name: string): void {
    const y = b.y + b.h / 2;
    const x = b.x + LAMP_R + 1;
    if (before !== after && e < 1) {
      this.disc(ctx, x, y, LAMP_R, aspectColour(p, before));
      ctx.globalAlpha = e;
    }
    this.disc(ctx, x, y, LAMP_R, aspectColour(p, after));
    ctx.globalAlpha = 1;
    ctx.font = this.font;
    ctx.textBaseline = "top";
    ctx.fillStyle = after === "dark" ? p.muted : aspectColour(p, after);
    ctx.fillText(name, b.x + 2 * LAMP_R + 6, b.y + 2);
  }

  private text(ctx: CanvasRenderingContext2D, p: YardPalette, t: TextItem): void {
    const colour = toneColour(p, t.tone);
    this.lines(ctx, t.lines, t.box.x, t.box.y + 1, t.kind === "manifest" ? p.muted : colour, colour);
  }

  private alarmBox(ctx: CanvasRenderingContext2D, p: YardPalette, t: TextItem, alpha: number): void {
    ctx.globalAlpha = alpha;
    ctx.fillStyle = p.panel;
    ctx.fillRect(t.box.x, t.box.y, t.box.w, t.box.h);
    ctx.strokeStyle = p.danger;
    ctx.lineWidth = 2;
    ctx.strokeRect(t.box.x + 1, t.box.y + 1, t.box.w - 2, t.box.h - 2);
    this.lines(ctx, t.lines, t.box.x + PAD, t.box.y + 4, p.danger, p.text);
    ctx.globalAlpha = 1;
  }

  /** A state's name on the switch's route, whole, in the junction's size, centred in its box's height. */
  private routeName(ctx: CanvasRenderingContext2D, name: string, b: Box, colour: string): void {
    ctx.textBaseline = "middle";
    ctx.font = this.routeBold;
    ctx.fillStyle = colour;
    ctx.fillText(name, b.x + 3, b.y + b.h / 2);
    ctx.textBaseline = "top";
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

const ORIGIN: Point = { x: 0, y: 0 };
const FALLBACK_ENDS: Ends = { from: ORIGIN, to: ORIGIN };

/** The car item of car `id` in a frame, or null: a short scan, without allocating. */
function find(f: SceneFrame, id: number): CarItem | null {
  for (const c of f.cars) if (c.car.id === id) return c;
  return null;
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
