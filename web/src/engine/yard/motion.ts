import type { Box } from "../geometry.ts";
import type { CarPhase } from "../payment/types.ts";
import type { Point } from "./geometry.ts";
import type { CarItem } from "./scene.ts";

/**
 * How the yard moves from one picture to the next (ADR 0025). A transition
 * runs from the frame drawn to the frame of the new event, and every value
 * here is a pure function of the two frames and the transition's progress
 * t in [0, 1]. Only what the event changed moves: a car leaves its station
 * and runs to its place on the section, runs on into the station it
 * reaches, goes dark where it is lost, or is turned back at a buffer stop;
 * points are thrown and the switch's route lights on; lamps change; a lock closes; a
 * clamp goes on; a station goes dark; the alarm veil falls.
 */

/** How long a transition takes when nothing comes sooner: a manual step, or slow playback. */
export const MOTION_MS = 360;
/** Playing, a transition takes at most this share of the time until the next event, so it ends before that event. */
export const MOTION_SHARE = 0.8;
/** A transition shorter than this ends within a frame or two at 60 fps, so the yard steps instead. */
export const MIN_MOTION_MS = 40;
/** The share of a transition in which a committing station's lock closes; its cars leave after it. */
export const LOCK_SHARE = 0.35;
/** The farthest forward, in scene frames, a move is drawn as motion; a longer jump is a seek and steps. */
export const MAX_MOTION_FRAMES = 4;
/** How far a car a tombstone refuses is pushed back from the buffer stop, in car lengths, as it turns back. */
const TURN_BACK = 0.5;

/**
 * How long the transition to a new event takes, given how long the playhead
 * stays on it (0 when paused: a manual step), or 0 to step without motion.
 */
export function transitionMs(dwellMs: number): number {
  const ms = dwellMs <= 0 ? MOTION_MS : Math.min(MOTION_MS, dwellMs * MOTION_SHARE);
  return ms < MIN_MOTION_MS ? 0 : ms;
}

/** Slow out of the start and into the end, as a car or a blade does. */
export function ease(t: number): number {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
}

export function clamp01(t: number): number {
  return t <= 0 ? 0 : t >= 1 ? 1 : t;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** How much of something is shown partway through a transition: on in both frames 1, off in both 0, else fading in or out. */
export function shown(before: boolean, after: boolean, t: number): number {
  if (before === after) return after ? 1 : 0;
  return after ? t : 1 - t;
}

/** How closed a station's lock is: it closes in the first LOCK_SHARE of the transition that starts a commit. */
export function lockClosure(before: boolean, after: boolean, t: number): number {
  if (!after) return 0;
  return before ? 1 : ease(t / LOCK_SHARE);
}

/** The progress of a car that leaves a station, after its lock has closed when the station commits in this step. */
export function departure(t: number, waitsForLock: boolean): number {
  return waitsForLock ? ease((t - LOCK_SHARE) / (1 - LOCK_SHARE)) : ease(t);
}

/** A car's place and look partway through a transition. Written in place, so drawing a frame allocates nothing. */
export interface CarPose {
  x: number;
  y: number;
  w: number;
  h: number;
  /** 1 drawn whole, 0 gone. */
  alpha: number;
  /** 0 lit, 1 dark: a lost car. */
  dark: number;
}

export function newPose(): CarPose {
  return { x: 0, y: 0, w: 0, h: 0, alpha: 1, dark: 0 };
}

/** The ends of a car's section: the station it leaves and the station it runs to. */
export interface Ends {
  readonly from: Point;
  readonly to: Point;
}

function darkOf(c: CarItem): number {
  return c.phase === "lost" ? 1 : 0;
}

function centredAt(out: CarPose, b: Box, x: number, y: number): void {
  out.w = b.w;
  out.h = b.h;
  out.x = x - b.w / 2;
  out.y = y - b.h / 2;
}

/**
 * A car that is on screen before and after the event: it moves from its
 * place to its new one (on to the far end on arrival, back a place when
 * another car passes it, along when another car takes its place), and goes dark when
 * it is lost.
 */
export function movePose(a: CarItem, b: CarItem, t: number, out: CarPose): CarPose {
  const e = ease(t);
  out.x = lerp(a.box.x, b.box.x, e);
  out.y = lerp(a.box.y, b.box.y, e);
  out.w = b.box.w;
  out.h = b.box.h;
  out.alpha = 1;
  out.dark = lerp(darkOf(a), darkOf(b), e);
  return out;
}

/** A car the event sends: it leaves its station (after the lock closes, if the station commits) for its place. */
export function enterPose(b: CarItem, ends: Ends, t: number, waitsForLock: boolean, out: CarPose): CarPose {
  const p = departure(t, waitsForLock);
  centredAt(out, b.box, ends.from.x, ends.from.y);
  out.x = lerp(out.x, b.box.x, p);
  out.y = lerp(out.y, b.box.y, p);
  out.alpha = clamp01(p * 3);
  out.dark = darkOf(b) * p;
  return out;
}

/**
 * What became of a car by event `seq`, which it is gone from: arrived or lost once its end has passed, even where the
 * move skips the frame of its end (story playback stops only at story steps); else as it was drawn.
 */
export function reachedBy(a: CarItem, seq: number): CarPhase {
  if (seq < a.car.end) return a.phase;
  return a.car.lost ? "lost" : "arrived";
}

/**
 * A car gone after the event, `reached` being what became of it (reachedBy): one that arrived runs into its station;
 * one a tombstone refused at the buffer stop is turned back from it; one lost goes dark and fades where it is.
 */
export function leavePose(a: CarItem, reached: CarPhase, ends: Ends, t: number, out: CarPose): CarPose {
  const e = ease(t);
  out.w = a.box.w;
  out.h = a.box.h;
  out.alpha = 1 - e;
  out.dark = lerp(darkOf(a), reached === "lost" ? 1 : 0, e);
  const cx = a.box.x + a.box.w / 2;
  const cy = a.box.y + a.box.h / 2;
  let tx = cx;
  let ty = cy;
  if (a.phase === "arrived" && a.car.refused) {
    // Back the way it came: away from the station it reached, toward the one it left.
    const dx = ends.from.x - ends.to.x;
    const dy = ends.from.y - ends.to.y;
    const len = Math.hypot(dx, dy) || 1;
    const back = TURN_BACK * (Math.abs(dx) >= Math.abs(dy) ? a.box.w : a.box.h);
    tx = cx + (dx / len) * back;
    ty = cy + (dy / len) * back;
  } else if (reached === "arrived") {
    tx = ends.to.x;
    ty = ends.to.y;
  }
  out.x = lerp(cx, tx, e) - a.box.w / 2;
  out.y = lerp(cy, ty, e) - a.box.h / 2;
  return out;
}

/** A car at rest in a frame. */
export function restPose(b: CarItem, out: CarPose): CarPose {
  out.x = b.box.x;
  out.y = b.box.y;
  out.w = b.box.w;
  out.h = b.box.h;
  out.alpha = 1;
  out.dark = darkOf(b);
  return out;
}

/** The share of a transition in which points are thrown; the route lights from the state after it. */
export const THROW_SHARE = 0.4;

/** How far points have been thrown partway through a transition: over its first THROW_SHARE, eased. */
export function throwOf(t: number): number {
  return ease(t / THROW_SHARE);
}
