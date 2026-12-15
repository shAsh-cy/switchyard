import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { STORIES, storyUrl } from "../../fixtures/catalog.ts";
import { YARD_ELEMENTS, legendSpots } from "../model/yardLegend.ts";
import { PaymentModel } from "../payment/model.ts";
import { CheckpointIndex } from "../state/checkpoints.ts";
import { TraceIndex } from "../state/traceIndex.ts";
import { TimelineModel } from "../timeline/model.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import { YardKeySamples, cropOf } from "./keySamples.ts";
import type { Layer } from "./renderer.ts";
import { YardScene } from "./scene.ts";

/** A layer nothing is drawn on: the samples are found without drawing. */
const blank = (): Layer => ({ ctx: {} as CanvasRenderingContext2D, image: {} as CanvasImageSource, resize: () => undefined });

function sceneOf(id: string, width: number): YardScene {
  const story = STORIES.find((s) => s.id === id);
  if (story === undefined) throw new Error(`no ${id} story`);
  const d = new BinaryTraceDecoder(new Uint8Array(readFileSync(fileURLToPath(storyUrl(story)))).buffer);
  const model = new PaymentModel({ decoder: d, index: new TraceIndex(d), model: new TimelineModel(d), checkpoints: new CheckpointIndex(d) }, story.focusTxn);
  return new YardScene(model, width);
}

describe("the key's samples", () => {
  it("finds each element in the first frame that draws it, outside the alarm's veil where it can", () => {
    const scene = sceneOf("bug", 900);
    const samples = new YardKeySamples(scene, blank);
    for (const e of YARD_ELEMENTS) {
      const first = scene.all().find((f) => legendSpots(scene, f.seq).some((s) => s.element === e));
      const s = samples.sample(e);
      if (first === undefined) {
        expect(s, e).toBeUndefined();
        continue;
      }
      expect(s, e).toBeDefined();
      if (s === undefined) continue;
      // The box is one the legend gives for the element at that frame.
      expect(legendSpots(scene, s.frame.seq).some((l) => l.element === e && l.box.x === s.box.x && l.box.y === s.box.y), e).toBe(true);
      if (!first.alarm) expect(s.frame.alarm, e).toBe(false);
    }
    // The bug's payment draws its stations, cars, and the open buffer stop.
    expect(samples.sample("station")).toBeDefined();
    expect(samples.sample("car")).toBeDefined();
  });

  it("has none without a payment", () => {
    const samples = new YardKeySamples(null, blank);
    for (const e of YARD_ELEMENTS) expect(samples.sample(e)).toBeUndefined();
  });

  it("crops an element with room around it, at the sample's proportions, inside the yard", () => {
    const c = cropOf({ x: 100, y: 50, w: 20, h: 10 }, 2, 400, 300);
    expect(c.w / c.h).toBeCloseTo(2);
    expect(c.x).toBeLessThanOrEqual(100);
    expect(c.x + c.w).toBeGreaterThanOrEqual(120);
    expect(c.y).toBeLessThanOrEqual(50);
    expect(c.y + c.h).toBeGreaterThanOrEqual(60);
    // At an edge it is moved in, not cut.
    const edge = cropOf({ x: 0, y: 0, w: 10, h: 10 }, 2, 400, 300);
    expect(edge.x).toBe(0);
    expect(edge.y).toBe(0);
    // Never larger than the yard.
    const big = cropOf({ x: 0, y: 0, w: 1000, h: 10 }, 2, 400, 300);
    expect(big.w).toBeLessThanOrEqual(400);
    expect(big.h).toBeLessThanOrEqual(300);
  });
});
