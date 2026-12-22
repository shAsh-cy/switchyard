import type { Aspect } from "../payment/types.ts";
import type { Box } from "../geometry.ts";
import { ARROW_HALF, ARROW_L, BLADE, CAR_PAD, CLAMP_HALF, CLAMP_LOCK, DESK_TYPE, HEAD_H, HEAD_W, PLATE_PAD, type Arrow, type JunctionGeo, type LinkGeo, type Point, type YardGeometry, type YardType } from "./geometry.ts";
import { clamp01, ease, enterPose, leavePose, lerp, lockClosure, movePose, newPose, reachedBy, restPose, shown, throwOf, type CarPose, type Ends } from "./motion.ts";
import { NO_SELECTION, type YardSelection } from "./stage.ts";
import { framed, insetOf, type CarItem, type Clamp, type LinkState, type SceneFrame, type TextItem, type Tone, type YardScene } from "./scene.ts";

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

// The selection is the stage's, which the recorder loads before the renderer (src/ui/yard/palette.ts).
export { NO_SELECTION, type YardSelection } from "./stage.ts";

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

/** Track, lit or not, on the links and on the points: solid mimic-panel track. */
export const TRACK_W = 6;
/** A section with a car on it now: wider than the route behind it, and in the caution colour of something in progress. */
export const OCCUPIED_W = 8;
const FRAME_W = 2;
/** The panel's frame while the alarm sounds. */
export const ALARM_FRAME_W = 6;
const PLATE_EDGE = 1.5;
/** A signal's lamp: 11 px across. */
export const LAMP_R = 5.5;
const NO_DASH: number[] = [];
const DASH: number[] = [4, 3];
/** The empty place of a clamp: its bar's outline, dashed, as heavy as track's edge. */
const CLAMP_DASH: number[] = [6, 4];
const CLAMP_EDGE = 3;
const LOCK_W = 10;
/** The clamp's bar across both sections: as thick as track, so it reads as a part of the points. */
export const BAR_W = 8;
/** How far a lock's shackle stands open above its body. */
const SHACKLE_LIFT = 4;
/** The arrowhead that shows a car's direction: this far beyond the car's leading edge, and as wide each side. */
const HEAD = 5;
const SELECT_GAP = 3;

/**
 * Which parts of a frame a pass draws: all of them; only those a move does not change (`still`), which are drawn once
 * per move into the move layer; or only those it does (`moving`), drawn over that layer each frame.
 */
const ALL = 0;
const STILL = 1;
const MOVING = 2;
type Part = typeof ALL | typeof STILL | typeof MOVING;

/** Whether a pass of `part` draws a piece that the move does or does not change. */
function drawn(part: Part, changes: boolean): boolean {
  return part === ALL || (part === MOVING) === changes;
}

/** Whether a move changes how a link is drawn: its sections, the cross of a partition, a refusal, its clamp. */
function linkChanges(a: LinkState | undefined, b: LinkState): boolean {
  if (a === undefined) return true;
  return a.requestLit !== b.requestLit || a.replyLit !== b.replyLit || a.requestOn !== b.requestOn || a.replyOn !== b.replyOn || a.blocked !== b.blocked || a.refused !== b.refused || a.clamp !== b.clamp || a.isolated !== b.isolated;
}

function sameFlags(a: readonly (boolean | number)[], b: readonly (boolean | number)[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Whether a move changes the switch's points: its state, its signal, the route lit, or a blade. */
function routeChanges(a: SceneFrame, b: SceneFrame): boolean {
  return a.route.state !== b.route.state || a.route.aspect !== b.route.aspect || !sameFlags(a.route.lit, b.route.lit) || !sameFlags(a.route.blades, b.route.blades);
}

/**
 * Draws the yard on a 2D canvas. The fixed parts (panel, unlit track,
 * nameplates, the points' track) are drawn once per scene, size, and
 * palette into a layer. Given a second layer, the parts a move does not
 * change (its words, the sections, signals, plates and points it leaves as
 * they were) are drawn over a copy of the first once per move, and each
 * frame copies that and draws only what moves or fades; without one, each
 * frame draws everything over the fixed layer, the same picture. A frame
 * draws from the scene frames' precomputed items and the pure motion
 * functions, and allocates nothing.
 */
export class CanvasYardRenderer implements YardRenderer {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly layer: Layer;
  private readonly move: Layer | null;
  /** The move the move layer holds: its frames, or none drawn since the fixed layer, the selection or the size changed. */
  private movedFrom: SceneFrame | null = null;
  private movedTo: SceneFrame | null = null;
  private scene: YardScene | null = null;
  private palette: YardPalette | null = null;
  private selection: YardSelection = NO_SELECTION;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private fixedValid = false;
  private type: YardType = DESK_TYPE;
  private font = "";
  private bold = "";
  private nameBold = "";
  private route = "";
  /** Per scene: each link's ends for a request (index 2 * link) and a reply (2 * link + 1), and each plate's index by node. */
  private ends: Ends[] = [];
  private plateOf = new Map<number, number>();
  private readonly pose: CarPose = newPose();
  private readonly tip = { x: 0, y: 0 };

  constructor(ctx: CanvasRenderingContext2D, layer: Layer, move: Layer | null = null) {
    this.ctx = ctx;
    this.layer = layer;
    this.move = move;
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
    this.move?.resize(c.width, c.height);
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
    this.type = g?.type ?? DESK_TYPE;
    this.fonts();
  }

  setPalette(palette: YardPalette): void {
    this.palette = palette;
    this.fonts();
    this.fixedValid = false;
  }

  private fonts(): void {
    const face = this.palette?.font ?? "";
    const t = this.type;
    this.font = `${String(t.font)}px ${face}`;
    this.bold = `600 ${String(t.font)}px ${face}`;
    this.nameBold = `600 ${String(t.name)}px ${face}`;
    this.route = `${String(t.route)}px ${face}`;
  }

  setSelection(selection: YardSelection): void {
    this.selection = selection;
    this.movedTo = null;
  }

  render(to: SceneFrame, from: SceneFrame | null, t: number): void {
    const p = this.palette;
    // An empty canvas (no payment selected) has nothing to draw, and drawImage refuses an empty layer.
    if (p === null || this.width === 0 || this.height === 0) return;
    const ctx = this.ctx;
    if (!this.fixedValid) {
      this.drawFixed(this.layer.ctx, p);
      this.fixedValid = true;
      this.movedTo = null;
    }
    const scene = this.scene;
    const a = from ?? to;
    const k = from === null ? 1 : clamp01(t);
    // A frame at rest is drawn once; only a move, drawn many times, is worth its layer.
    const move = from === null ? null : this.move;
    let under = this.layer.image;
    if (scene !== null && move !== null) {
      if (this.movedTo !== to || this.movedFrom !== a) {
        this.copy(move.ctx, this.layer.image);
        this.drawFrame(move.ctx, p, scene.geometry, a, to, k, STILL);
        this.movedFrom = a;
        this.movedTo = to;
      }
      under = move.image;
    }
    this.copy(ctx, under);
    if (scene !== null) this.drawFrame(ctx, p, scene.geometry, a, to, k, move === null ? ALL : MOVING);
  }

  /** Copies a layer onto a canvas and sets it up to draw the yard in CSS pixels. */
  private copy(ctx: CanvasRenderingContext2D, image: CanvasImageSource): void {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(image, 0, 0);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    // Glyphs at the type's exact advance, as the geometry measures them, not rounded to whole pixels by hinting.
    ctx.textRendering = "geometricPrecision";
  }

  /**
   * Draws the `part` of the move from `a` to `to`, `k` of the way. The parts a move changes are apart on the panel
   * from the parts it does not, but for the stations' plates and the deadlines' plates, which are drawn each frame;
   * so drawing the second under the first gives the picture drawing all in order does.
   */
  private drawFrame(ctx: CanvasRenderingContext2D, p: YardPalette, g: YardGeometry, a: SceneFrame, to: SceneFrame, k: number, part: Part): void {
    const e = ease(k);
    this.drawLinks(ctx, p, g, a, to, k, false, part);
    if (drawn(part, routeChanges(a, to))) this.drawPoints(ctx, p, g.junction, a, to, k);
    this.drawPlates(ctx, p, g, a, to, k, part);
    for (let i = 0; i < to.signals.length; i++) {
      const s = to.signals[i];
      if (s === undefined) continue;
      const was = a.signals[i]?.aspect ?? s.aspect;
      if (drawn(part, was !== s.aspect)) this.signal(ctx, p, s.box, was, s.aspect, e, s.name);
    }
    // The words of a frame are its own, whatever the move: drawn once per move, but for the deadlines' plates, which
    // stand where a bank's section leaves the switch on a phone and are drawn over it each frame, as without the layer.
    for (const t2 of to.texts) if (t2.kind !== "alarm" && drawn(part, t2.kind === "note" || t2.kind === "notice")) this.text(ctx, p, t2);
    if (part === STILL) return;
    const veil = shown(a.alarm, to.alarm, e);
    if (veil > 0) this.drawAlarm(ctx, p, g, a, to, k, veil);
    // Cars last: under a violation only the cars of its route are left, and they stand over the veil.
    this.drawCars(ctx, p, a, to, a === to ? 1 : k, a !== to);
    // A clamp's empty place over them: a request that ran through it stands across it, or up to it (LinkGeo.stand).
    this.drawClamps(ctx, p, g, a, to, e, "open", ALL);
  }

  /**
   * The alarm takes the panel: everything so far dims to about half; the violation's route, the banks with their
   * manifests and signals, the weighbridge and the open buffer stop are drawn again over the veil; the panel's frame
   * turns to the alarm's colour and the alarm's lamp lights.
   */
  private drawAlarm(ctx: CanvasRenderingContext2D, p: YardPalette, g: YardGeometry, a: SceneFrame, to: SceneFrame, k: number, veil: number): void {
    const e = ease(k);
    ctx.globalAlpha = veil;
    ctx.fillStyle = p.dim;
    ctx.fillRect(0, 0, this.width, this.height);
    ctx.globalAlpha = 1;
    this.drawLinks(ctx, p, g, a, to, k, true, ALL);
    for (let i = 0; i < to.signals.length; i++) {
      const s = to.signals[i];
      if (s?.lift === true) this.signal(ctx, p, s.box, a.signals[i]?.aspect ?? s.aspect, s.aspect, e, s.name);
    }
    // The stubs from the manifests to the weighbridge, which stand over the veil with them.
    for (const b of g.beam) this.line(ctx, b, p.muted, 2);
    for (const t2 of to.texts) if (t2.lift && t2.kind !== "alarm") this.text(ctx, p, t2);
    ctx.globalAlpha = veil;
    ctx.strokeStyle = p.danger;
    ctx.lineWidth = ALARM_FRAME_W;
    ctx.strokeRect(ALARM_FRAME_W / 2, ALARM_FRAME_W / 2, this.width - ALARM_FRAME_W, this.height - ALARM_FRAME_W);
    ctx.globalAlpha = 1;
    for (const t2 of to.texts) if (t2.kind === "alarm") this.alarmPlate(ctx, p, t2, veil);
  }

  private drawFixed(ctx: CanvasRenderingContext2D, p: YardPalette): void {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = p.panel;
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    const scene = this.scene;
    if (scene === null) return;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    // Glyphs at the type's exact advance, as the geometry measures them, not rounded to whole pixels by hinting.
    ctx.textRendering = "geometricPrecision";
    const g = scene.geometry;
    ctx.strokeStyle = p.trackOff;
    ctx.lineWidth = FRAME_W;
    ctx.strokeRect(FRAME_W / 2, FRAME_W / 2, g.width - FRAME_W, g.height - FRAME_W);
    ctx.lineJoin = "miter";
    ctx.lineCap = "butt";
    for (const l of g.links) {
      this.line(ctx, l.request, p.trackOff, TRACK_W);
      this.line(ctx, l.reply, p.trackOff, TRACK_W);
      this.arrow(ctx, l.arrows.request, p.trackOff, 0);
      this.arrow(ctx, l.arrows.reply, p.trackOff, 0);
    }
    const j = g.junction;
    this.frame(ctx, j.box, p.panel, p.muted);
    ctx.font = this.bold;
    ctx.fillStyle = p.muted;
    ctx.textBaseline = "top";
    for (let i = 0; i < j.title.lines.length; i++) ctx.fillText(j.title.lines[i] ?? "", j.title.at.x, j.title.at.y + 1 + i * this.type.line);
    for (const ed of j.edges) this.line(ctx, ed.path, p.trackOff, TRACK_W);
    // Where two legs meet at a state, their butt ends leave the outside of the corner open: it is filled, so the
    // track turns as one.
    for (const n of j.nodes) if (this.meeting(j, n.at, null, null) > 1) this.corner(ctx, n.at, p.trackOff);
    for (const b of g.beam) this.line(ctx, b, p.muted, 2);
    for (const t of scene.fixed) {
      if (t.kind !== "plate") continue;
      this.frame(ctx, t.box, p.plate, p.muted);
      this.lines(ctx, t.lines, t.box.x + insetOf(t.kind), t.box.y + 4, p.text, p.muted, true);
    }
  }

  /** A framed plate: its fill and its edge, inside its box. */
  private frame(ctx: CanvasRenderingContext2D, b: Box, fill: string, edge: string, width = PLATE_EDGE): void {
    ctx.fillStyle = fill;
    ctx.fillRect(b.x, b.y, b.w, b.h);
    ctx.strokeStyle = edge;
    ctx.lineWidth = width;
    ctx.strokeRect(b.x + width / 2, b.y + width / 2, b.w - width, b.h - width);
  }

  private drawLinks(ctx: CanvasRenderingContext2D, p: YardPalette, g: YardGeometry, a: SceneFrame, f: SceneFrame, k: number, isolated: boolean, part: Part): void {
    const e = ease(k);
    ctx.lineCap = "butt";
    ctx.lineJoin = "miter";
    for (let i = 0; i < g.links.length; i++) {
      const l = g.links[i];
      const s = f.links[i];
      if (l === undefined || s?.isolated !== isolated || !drawn(part, linkChanges(a.links[i], s))) continue;
      const was = a.links[i] ?? s;
      if (isolated) {
        this.section(ctx, l.request, l.arrows.request, p.danger, TRACK_W, 1);
        this.section(ctx, l.reply, l.arrows.reply, p.danger, TRACK_W, 1);
      } else {
        // A section lights as a car enters it and stays lit once the payment has taken it; while a car is on it, it
        // is occupied: wider, in the caution colour.
        this.section(ctx, l.request, l.arrows.request, p.trackOn, TRACK_W, shown(was.requestLit, s.requestLit, e));
        this.section(ctx, l.reply, l.arrows.reply, p.trackOn, TRACK_W, shown(was.replyLit, s.replyLit, e));
        this.section(ctx, l.request, l.arrows.request, p.caution, OCCUPIED_W, shown(was.requestOn, s.requestOn, e));
        this.section(ctx, l.reply, l.arrows.reply, p.caution, OCCUPIED_W, shown(was.replyOn, s.replyOn, e));
      }
      if (s.blocked) this.cross(ctx, l.track, p.danger);
      if (s.refused) {
        ctx.fillStyle = p.reversed;
        ctx.fillRect(l.buffer.x - 3, l.buffer.y - 8, 6, 16);
      }
    }
    if (!isolated) this.drawClamps(ctx, p, g, a, f, e, "locked", part);
  }

  /** A section's track and its arrowhead, `alpha` strong. */
  private section(ctx: CanvasRenderingContext2D, pts: readonly Point[], head: Arrow, colour: string, width: number, alpha: number): void {
    if (alpha <= 0) return;
    this.line(ctx, pts, colour, width, alpha);
    this.arrow(ctx, head, colour, width - TRACK_W, alpha);
  }

  /** An arrowhead on a section, pointing the way its messages go, `grow` px wider each side for an occupied section. */
  private arrow(ctx: CanvasRenderingContext2D, a: Arrow, colour: string, grow: number, alpha = 1): void {
    const half = ARROW_HALF + grow / 2;
    const l = ARROW_L / 2;
    ctx.globalAlpha = alpha;
    ctx.fillStyle = colour;
    ctx.beginPath();
    ctx.moveTo(a.x + a.ux * l, a.y + a.uy * l);
    ctx.lineTo(a.x - a.ux * l - a.uy * half, a.y - a.uy * l + a.ux * half);
    ctx.lineTo(a.x - a.ux * l + a.uy * half, a.y - a.uy * l - a.ux * half);
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  /** The clamps of the links in `state` in either frame: the locked ones under the cars, the empty places over them. */
  private drawClamps(ctx: CanvasRenderingContext2D, p: YardPalette, g: YardGeometry, a: SceneFrame, f: SceneFrame, e: number, state: Clamp, part: Part): void {
    for (let i = 0; i < g.links.length; i++) {
      const l = g.links[i];
      const s = f.links[i];
      // A locked clamp is drawn with its link's sections, in the same pass.
      if (l === undefined || s === undefined || !drawn(part, linkChanges(a.links[i], s))) continue;
      const was = a.links[i]?.clamp ?? s.clamp;
      if (was === state || s.clamp === state) this.clamp(ctx, p, l, was, s.clamp, e);
    }
  }

  /**
   * The clamp at a link's buffer stop: a bar across both sections with its
   * lock, put on (solid) while a tombstone stands; where a cancel was
   * answered without one, the clamp's place is left empty (the bar's dashed
   * outline at track weight and an open lock). Going on, the bar closes
   * across the sections. A stub joins it to its label where the label
   * stands under it.
   */
  private clamp(ctx: CanvasRenderingContext2D, p: YardPalette, l: LinkGeo, before: Clamp, after: Clamp, e: number): void {
    const state = after === "none" ? before : after;
    if (state === "none") return;
    const amount = before === after ? 1 : after === "none" ? 1 - e : e;
    if (amount <= 0) return;
    const { at, ux, uy, lock } = l.clamp;
    const locked = state === "locked";
    const colour = locked ? p.reversed : p.danger;
    ctx.globalAlpha = amount;
    if (l.leader !== null) this.line(ctx, l.leader, colour, 2, amount);
    ctx.globalAlpha = locked ? 1 : amount;
    const half = CLAMP_HALF * (locked ? amount : 1);
    if (locked) {
      ctx.strokeStyle = colour;
      ctx.lineWidth = BAR_W;
      ctx.lineCap = "butt";
      ctx.beginPath();
      ctx.moveTo(at.x + uy * half, at.y - ux * half);
      ctx.lineTo(at.x - uy * half, at.y + ux * half);
      ctx.stroke();
    } else {
      // The empty place: the bar's outline, dashed, where the clamp would be.
      const bx = Math.abs(uy) * CLAMP_HALF + Math.abs(ux) * (BAR_W / 2);
      const by = Math.abs(ux) * CLAMP_HALF + Math.abs(uy) * (BAR_W / 2);
      ctx.setLineDash(CLAMP_DASH);
      ctx.strokeStyle = colour;
      ctx.lineWidth = CLAMP_EDGE;
      ctx.strokeRect(at.x - bx, at.y - by, 2 * bx, 2 * by);
      ctx.setLineDash(NO_DASH);
    }
    ctx.globalAlpha = amount;
    this.padlock(ctx, colour, lock.x, lock.y, locked);
    ctx.globalAlpha = 1;
  }

  /** A padlock centred on (x, y), inside a CLAMP_LOCK square: a shackle over a body, solid when locked, outlined and open when not. */
  private padlock(ctx: CanvasRenderingContext2D, colour: string, x: number, y: number, locked: boolean): void {
    const s = CLAMP_LOCK;
    const body = s * 0.6;
    ctx.fillStyle = colour;
    ctx.strokeStyle = colour;
    ctx.lineWidth = 2;
    if (locked) ctx.fillRect(x - s / 2, y + s / 2 - body, s, body);
    else ctx.strokeRect(x - s / 2 + 1, y + s / 2 - body + 1, s - 2, body - 2);
    ctx.beginPath();
    ctx.arc(x, y + s / 2 - body - (locked ? 0 : 3), s * 0.3, Math.PI, 0);
    ctx.stroke();
  }

  /**
   * The switch's points: the route taken lit (a transition the switch takes now lights from its state to the next),
   * the points of each state lying on the exit the route left by, thrown as the switch leaves the state, and a
   * signal head at each state, lit at the current one. Every leg stays whole track from the line it leaves to the
   * line it reaches, lit or not: the blade lies along its exit, in that exit's colour, and shows as it swings.
   */
  private drawPoints(ctx: CanvasRenderingContext2D, p: YardPalette, j: JunctionGeo, a: SceneFrame, f: SceneFrame, k: number): void {
    ctx.lineCap = "butt";
    ctx.lineJoin = "miter";
    const thrown = throwOf(k);
    for (let i = 0; i < j.edges.length; i++) {
      if (f.route.lit[i] !== true) continue;
      const ed = j.edges[i];
      if (ed === undefined) continue;
      // A transition the switch takes now: the points are thrown, then the route lights from its state to the next.
      const share = a.route.lit[i] === true ? 1 : clamp01((k - 0.3) / 0.7);
      if (share > 0) this.partial(ctx, ed.path, ease(share), p.trackOn, TRACK_W);
    }
    // The lit route turns as one where it runs from one leg into the next.
    for (const n of j.nodes) if (this.meeting(j, n.at, a.route.lit, f.route.lit) > 1) this.corner(ctx, n.at, p.trackOn);
    for (let i = 0; i < j.points.length; i++) {
      const pt = j.points[i];
      const now = f.route.blades[i];
      if (pt === undefined || now === undefined) continue;
      const was = a.route.blades[i] ?? now;
      const lit = f.route.lit[now] === true;
      this.blade(ctx, j, pt.at, was, now, was === now ? 1 : thrown, lit ? p.trackOn : p.trackOff);
    }
    const moved = a.route.state !== f.route.state;
    const e = ease(k);
    for (const n of j.nodes) {
      const on = n.state === f.route.state;
      const was = n.state === a.route.state;
      const before: Aspect = was ? a.route.aspect : "dark";
      const after: Aspect = on ? f.route.aspect : "dark";
      this.head(ctx, p, n.box.x, n.box.y, moved ? before : after, after, e);
      this.named(ctx, n.lines[0] ?? "", n.box.x, n.box.y, this.route, on ? p.text : p.muted);
    }
  }

  /**
   * How many legs meet at a state's place: all of them, or with `before` and `now`, those of the route lit before a
   * move, ending there, and at most one lit now, leaving it.
   */
  private meeting(j: JunctionGeo, at: Point, before: readonly boolean[] | null, now: readonly boolean[] | null): number {
    let into = 0;
    let out = 0;
    for (let i = 0; i < j.edges.length; i++) {
      const path = j.edges[i]?.path;
      const first = path?.[0];
      const last = path?.at(-1);
      if (first === undefined || last === undefined) continue;
      if (last.x === at.x && last.y === at.y && (before === null || before[i] === true)) into++;
      if (first.x === at.x && first.y === at.y && (now === null || now[i] === true)) out++;
    }
    return before === null ? into + out : into + Math.min(1, out);
  }

  /** The square where two legs of track meet, TRACK_W across. */
  private corner(ctx: CanvasRenderingContext2D, at: Point, colour: string): void {
    ctx.fillStyle = colour;
    ctx.fillRect(at.x - TRACK_W / 2, at.y - TRACK_W / 2, TRACK_W, TRACK_W);
  }

  /** A blade at `at`, lying on exit `from` turning to exit `to`, `t` of the way. */
  private blade(ctx: CanvasRenderingContext2D, j: JunctionGeo, at: Point, from: number, to: number, t: number, colour: string): void {
    const angle = lerp(this.direction(j, from, at), this.direction(j, to, at), t);
    this.tip.x = at.x + Math.cos(angle) * BLADE;
    this.tip.y = at.y + Math.sin(angle) * BLADE;
    ctx.strokeStyle = colour;
    ctx.lineWidth = TRACK_W;
    ctx.beginPath();
    ctx.moveTo(at.x, at.y);
    ctx.lineTo(this.tip.x, this.tip.y);
    ctx.stroke();
  }

  /** The direction an exit leaves its points in, in radians. */
  private direction(j: JunctionGeo, exit: number, at: Point): number {
    const next = j.edges[exit]?.path[1] ?? at;
    return Math.atan2(next.y - at.y, next.x - at.x);
  }

  /** The first `share` (0 to 1) of a polyline's length. */
  private partial(ctx: CanvasRenderingContext2D, pts: readonly Point[], share: number, colour: string, width: number): void {
    let total = 0;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      if (a !== undefined && b !== undefined) total += Math.hypot(b.x - a.x, b.y - a.y);
    }
    let left = total * clamp01(share);
    ctx.strokeStyle = colour;
    ctx.lineWidth = width;
    ctx.beginPath();
    const first = pts[0];
    if (first === undefined) return;
    ctx.moveTo(first.x, first.y);
    for (let i = 1; i < pts.length && left > 0; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      if (a === undefined || b === undefined) continue;
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const u = len === 0 ? 1 : Math.min(1, left / len);
      ctx.lineTo(lerp(a.x, b.x, u), lerp(a.y, b.y, u));
      left -= len;
    }
    ctx.stroke();
  }

  private drawPlates(ctx: CanvasRenderingContext2D, p: YardPalette, g: YardGeometry, a: SceneFrame, f: SceneFrame, k: number, part: Part): void {
    for (let i = 0; i < g.plates.length; i++) {
      const pg = g.plates[i];
      const s = f.plates[i];
      if (pg === undefined || s === undefined) continue;
      const was = a.plates[i] ?? s;
      // Every frame: a lock stands at the plate's corner, where its sections start.
      if (part === STILL) continue;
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
        const x = pg.lock.x - LOCK_W - 3;
        const y = pg.lock.y + 3;
        ctx.globalAlpha = clamp01(closed * 2);
        ctx.fillStyle = p.caution;
        ctx.fillRect(x, y + 5, LOCK_W, 7);
        ctx.strokeStyle = p.caution;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(x + 2, y - (1 - closed) * SHACKLE_LIFT, LOCK_W - 4, 6);
        ctx.globalAlpha = 1;
      }
      if (this.selection.node === pg.node) this.ringAt(ctx, p, pg.box.x, pg.box.y, pg.box.w, pg.box.h);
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
    if (c.offending || c.refused || c.phase === "held") {
      // The car that broke an invariant in the alarm's colour; one a tombstone turned back in the buffer stop's; one
      // the network holds back in a neutral colour.
      ctx.strokeStyle = c.offending ? p.danger : c.refused ? p.reversed : p.muted;
      ctx.lineWidth = c.offending || c.refused ? 3 : 1.5;
      ctx.strokeRect(x - 0.5, y - 0.5, w + 1, h + 1);
    }
    const ink = pose.dark >= 0.5 ? p.muted : p.carText;
    this.lines(ctx, c.lines, x + CAR_PAD, y + 3, ink, ink, false);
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

  private ringAt(ctx: CanvasRenderingContext2D, p: YardPalette, x: number, y: number, w: number, h: number): void {
    ctx.strokeStyle = p.select;
    ctx.lineWidth = 2;
    ctx.strokeRect(x - SELECT_GAP, y - SELECT_GAP, w + 2 * SELECT_GAP, h + 2 * SELECT_GAP);
  }

  /**
   * A colour-light signal head at (x, y), HEAD_W by HEAD_H: a dark backplate (the panel's colour, edged) with a hood
   * over one lamp, on a post with a foot, the lamp changing from its aspect before to its aspect after; unlit (dark)
   * it shows the lamp's glass only.
   */
  private head(ctx: CanvasRenderingContext2D, p: YardPalette, x: number, y: number, before: Aspect, after: Aspect, e: number): void {
    const hh = HEAD_H - 5;
    const lx = x + HEAD_W / 2;
    // The post and its foot.
    ctx.fillStyle = p.muted;
    ctx.fillRect(lx - 1, y + hh, 2, HEAD_H - hh);
    ctx.fillRect(lx - 3, y + HEAD_H - 1.5, 6, 1.5);
    ctx.fillStyle = p.panel;
    ctx.beginPath();
    ctx.roundRect(x, y, HEAD_W, hh, [HEAD_W / 2, HEAD_W / 2, 2, 2]);
    ctx.fill();
    ctx.strokeStyle = p.muted;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    const ly = y + hh / 2 + 0.5;
    if (before !== after && e < 1) {
      this.disc(ctx, lx, ly, LAMP_R, aspectColour(p, before));
      ctx.globalAlpha = e;
    }
    this.disc(ctx, lx, ly, LAMP_R, aspectColour(p, after));
    ctx.globalAlpha = 1;
  }

  /** A station's signal: its head, and the state's name beside it in the aspect's colour. */
  private signal(ctx: CanvasRenderingContext2D, p: YardPalette, b: Box, before: Aspect, after: Aspect, e: number, name: string): void {
    const y = b.y + (b.h - HEAD_H) / 2;
    this.head(ctx, p, b.x, y, before, after, e);
    this.named(ctx, name, b.x, y, this.bold, after === "dark" ? p.muted : aspectColour(p, after));
  }

  /** A state's name after the signal head at (x, y). */
  private named(ctx: CanvasRenderingContext2D, name: string, x: number, y: number, font: string, colour: string): void {
    ctx.font = font;
    ctx.fillStyle = colour;
    ctx.textBaseline = "middle";
    ctx.fillText(name, x + HEAD_W + 6, y + HEAD_H / 2);
    ctx.textBaseline = "top";
  }

  private text(ctx: CanvasRenderingContext2D, p: YardPalette, t: TextItem): void {
    const colour = toneColour(p, t.tone);
    const b = t.box;
    if (framed(t.kind)) {
      // An instrument plate: framed in its tone where it warns, else in the plates' edge colour; a manifest's marked
      // postings in its tone.
      const plain = t.tone === "text" || t.tone === "muted" || t.kind === "manifest";
      this.frame(ctx, b, p.plate, plain ? p.muted : colour);
      if (t.kind === "note") this.head(ctx, p, b.x + PLATE_PAD, b.y + (b.h - HEAD_H) / 2, "caution", t.tone === "danger" ? "danger" : "caution", 1);
      const first = t.kind === "manifest" || t.kind === "phase" ? p.text : colour;
      this.lines(ctx, t.lines, b.x + insetOf(t.kind), b.y + 4, first, t.kind === "weighbridge" || t.kind === "clamp" ? colour : p.text, false, t.marked, colour);
      return;
    }
    if (t.kind === "hidden") {
      // The count of labels without room, outlined as the train graph's chip is (Legend.tsx, "N labels hidden").
      ctx.strokeStyle = colour;
      ctx.lineWidth = 1;
      ctx.strokeRect(b.x + 0.5, b.y + 0.5, b.w - 1, b.h - 1);
    }
    this.lines(ctx, t.lines, b.x + insetOf(t.kind), b.y, colour, colour, false);
  }

  private alarmPlate(ctx: CanvasRenderingContext2D, p: YardPalette, t: TextItem, alpha: number): void {
    const b = t.box;
    ctx.globalAlpha = alpha;
    this.frame(ctx, b, p.plate, p.danger, 3);
    this.head(ctx, p, b.x + PLATE_PAD, b.y + (b.h - HEAD_H) / 2, "dark", "danger", 1);
    this.lines(ctx, t.lines, b.x + insetOf(t.kind), b.y + 4, p.danger, p.text, true);
    ctx.globalAlpha = 1;
  }

  /**
   * Writes lines from (x, y): the first in `first` (bold, in the names' type when `named`), the rest in `rest`, and
   * the lines `marked` names in `mark`, bold.
   */
  private lines(ctx: CanvasRenderingContext2D, lines: readonly string[], x: number, y: number, first: string, rest: string, named: boolean, marked?: readonly number[], mark = rest): void {
    const t = this.type;
    ctx.textBaseline = "top";
    let at = y;
    for (let i = 0; i < lines.length; i++) {
      const hot = marked?.includes(i) === true;
      ctx.font = i === 0 ? (named ? this.nameBold : this.bold) : hot ? this.bold : this.font;
      ctx.fillStyle = i === 0 ? first : hot ? mark : rest;
      ctx.fillText(lines[i] ?? "", x, at + 1);
      at += i === 0 && named ? t.nameLine : t.line;
    }
  }

  /** A polyline, `alpha` strong. */
  private line(ctx: CanvasRenderingContext2D, pts: readonly Point[], colour: string, width: number, alpha = 1): void {
    if (alpha <= 0) return;
    ctx.globalAlpha = alpha;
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
    ctx.globalAlpha = 1;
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
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(x - 9, y - 9);
    ctx.lineTo(x + 9, y + 9);
    ctx.moveTo(x + 9, y - 9);
    ctx.lineTo(x - 9, y + 9);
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
