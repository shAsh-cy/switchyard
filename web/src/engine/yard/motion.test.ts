import { describe, expect, it } from "vitest";
import type { Car, CarPhase } from "../payment/types.ts";
import {
  LOCK_SHARE,
  MIN_MOTION_MS,
  MOTION_MS,
  MOTION_SHARE,
  bladeTip,
  departure,
  ease,
  enterPose,
  leavePose,
  lockClosure,
  reachedBy,
  movePose,
  newPose,
  restPose,
  shown,
  transitionMs,
} from "./motion.ts";
import type { CarItem } from "./scene.ts";

// The yard's motion is a pure function of two frames and the progress of the
// move between them; these pin each piece of it.

function item(phase: CarPhase, x: number, y: number, car: Partial<Car> = {}): CarItem {
  return {
    car: { id: 1, refused: false, ...car } as Car,
    phase,
    box: { x, y, w: 120, h: 40 },
    lines: ["Credit"],
    onLoop: false,
    dx: 1,
    dy: 0,
    offending: false,
    refused: phase === "arrived" && car.refused === true,
  };
}

const ends = { from: { x: 0, y: 100 }, to: { x: 400, y: 100 } };

describe("transition times", () => {
  it("takes MOTION_MS for a manual step and a share of the wait while playing", () => {
    expect(transitionMs(0)).toBe(MOTION_MS);
    expect(transitionMs(10_000)).toBe(MOTION_MS);
    expect(transitionMs(200)).toBeCloseTo(200 * MOTION_SHARE);
  });

  it("steps instead of moving when the next event comes within a frame or two", () => {
    expect(transitionMs((MIN_MOTION_MS - 1) / MOTION_SHARE)).toBe(0);
    expect(transitionMs(MIN_MOTION_MS / MOTION_SHARE)).toBeCloseTo(MIN_MOTION_MS);
  });
});

describe("easing and fades", () => {
  it("eases from 0 to 1 without overshoot", () => {
    expect(ease(-1)).toBe(0);
    expect(ease(0)).toBe(0);
    expect(ease(0.5)).toBeCloseTo(0.5);
    expect(ease(1)).toBe(1);
    expect(ease(2)).toBe(1);
    let last = 0;
    for (let t = 0; t <= 1; t += 0.05) {
      expect(ease(t)).toBeGreaterThanOrEqual(last);
      last = ease(t);
    }
  });

  it("fades what appears or goes, and keeps what stays", () => {
    expect(shown(false, false, 0.4)).toBe(0);
    expect(shown(true, true, 0.4)).toBe(1);
    expect(shown(false, true, 0.4)).toBe(0.4);
    expect(shown(true, false, 0.4)).toBeCloseTo(0.6);
  });
});

describe("the commit lock", () => {
  it("closes in the first part of the move that starts a commit and stays closed while it lasts", () => {
    expect(lockClosure(false, true, 0)).toBe(0);
    expect(lockClosure(false, true, LOCK_SHARE)).toBe(1);
    expect(lockClosure(false, true, 1)).toBe(1);
    expect(lockClosure(true, true, 0)).toBe(1);
    expect(lockClosure(true, false, 0.5)).toBe(0);
  });

  it("holds a departing car at its station until the lock has closed", () => {
    expect(departure(LOCK_SHARE, true)).toBe(0);
    expect(departure(LOCK_SHARE / 2, true)).toBe(0);
    expect(departure(LOCK_SHARE, false)).toBeGreaterThan(0);
    expect(departure(1, true)).toBe(1);
  });
});

describe("car poses", () => {
  it("rests on its place", () => {
    const p = restPose(item("running", 10, 20), newPose());
    expect(p).toEqual({ x: 10, y: 20, w: 120, h: 40, alpha: 1, dark: 0 });
    expect(restPose(item("lost", 10, 20), newPose()).dark).toBe(1);
  });

  it("moves from its old place to its new one, and goes dark when lost", () => {
    const out = newPose();
    expect(movePose(item("running", 100, 80), item("arrived", 260, 80), 0, out).x).toBe(100);
    expect(movePose(item("running", 100, 80), item("arrived", 260, 80), 0.5, out).x).toBeCloseTo(180);
    expect(movePose(item("running", 100, 80), item("held", 100, 140), 1, out).y).toBe(140);
    const lost = movePose(item("running", 100, 80), item("lost", 100, 80), 0.5, out);
    expect(lost.dark).toBeCloseTo(0.5);
    expect(lost.alpha).toBe(1);
  });

  it("enters from the station it leaves, after the lock when the station commits", () => {
    const b = item("running", 140, 80);
    const out = newPose();
    const start = enterPose(b, ends, 0, false, out);
    expect(start.x + start.w / 2).toBe(ends.from.x);
    expect(start.y + start.h / 2).toBe(ends.from.y);
    expect(start.alpha).toBe(0);
    expect(enterPose(b, ends, 1, false, out)).toMatchObject({ x: 140, y: 80, alpha: 1 });
    const held = enterPose(b, ends, LOCK_SHARE, true, out);
    expect(held.x + held.w / 2).toBe(ends.from.x);
    expect(enterPose(item("lost", 140, 80), ends, 1, false, out).dark).toBe(1);
  });

  it("runs an arrived car into its station, turns a refused one back, and fades a lost one where it is", () => {
    const out = newPose();
    const arrived = leavePose(item("arrived", 260, 80), "arrived", ends, 1, out);
    expect(arrived.x + arrived.w / 2).toBe(ends.to.x);
    expect(arrived.alpha).toBe(0);
    const refused = leavePose(item("arrived", 260, 80, { refused: true }), "arrived", ends, 1, out);
    expect(refused.x).toBeLessThan(260);
    expect(refused.y).toBe(80);
    const lost = leavePose(item("lost", 260, 80), "lost", ends, 0.5, out);
    expect(lost.x).toBe(260);
    expect(lost.dark).toBe(1);
    expect(lost.alpha).toBeCloseTo(0.5);
  });

  it("turns a refused car back along a vertical section too", () => {
    const down = { from: { x: 50, y: 0 }, to: { x: 50, y: 300 } };
    const p = leavePose(item("arrived", 0, 200, { refused: true }), "arrived", down, 1, newPose());
    expect(p.y).toBeLessThan(200);
    expect(p.x).toBe(0);
  });

  it("runs a car into its station when the move skips the frame of its delivery, and darkens one lost unseen", () => {
    // Story playback stops at story steps: a car drawn on its way may next be gone, its delivery not a step.
    const running = item("running", 160, 80, { end: 20, lost: false });
    expect(reachedBy(running, 19)).toBe("running");
    expect(reachedBy(running, 20)).toBe("arrived");
    const end = leavePose(running, reachedBy(running, 30), ends, 1, newPose());
    expect(end.x + end.w / 2).toBe(ends.to.x);
    expect(end.dark).toBe(0);
    const lost = item("running", 160, 80, { end: 20, lost: true });
    expect(reachedBy(lost, 30)).toBe("lost");
    const gone = leavePose(lost, "lost", ends, 1, newPose());
    expect(gone.x).toBe(160);
    expect(gone.dark).toBe(1);
    // A car that only leaves the picture (an alarm keeps the violation's section alone) fades where it is.
    const kept = leavePose(running, reachedBy(running, 10), ends, 1, newPose());
    expect(kept.x).toBe(160);
  });
});

describe("blades", () => {
  it("swing from the state the switch leaves to the one it sets", () => {
    const out = { x: 0, y: 0 };
    expect(bladeTip({ x: 0, y: 0 }, { x: 100, y: 50 }, 0, out)).toEqual({ x: 0, y: 0 });
    expect(bladeTip({ x: 0, y: 0 }, { x: 100, y: 50 }, 1, out)).toEqual({ x: 100, y: 50 });
  });
});
