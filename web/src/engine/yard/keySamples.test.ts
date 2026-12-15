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
import type { Layer, YardPalette } from "./renderer.ts";
import { YardScene } from "./scene.ts";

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

/** A 2D context that accepts every call and counts them by name. */
function counting(): {
  ctx: CanvasRenderingContext2D;
  calls: Map<string, unknown[][]>;
} {
  const calls = new Map<string, unknown[][]>();
  const state: Record<string | symbol, unknown> = {
    canvas: { width: 0, height: 0, style: {} },
  };
  const ctx = new Proxy(state, {
    get(t, k) {
      if (k in t) return t[k];
      return (...args: unknown[]) => {
        calls.set(String(k), [...(calls.get(String(k)) ?? []), args]);
        return k === "measureText"
          ? { width: 6 * String(args[0]).length }
          : undefined;
      };
    },
    set(t, k, v) {
      t[k] = v;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, calls };
}

/** A layer nothing is drawn on: the samples are found without drawing. */
const blank = (): Layer => ({
  ctx: {} as CanvasRenderingContext2D,
  image: {} as CanvasImageSource,
  resize: () => undefined,
});

function sceneOf(id: string, width: number): YardScene {
  const story = STORIES.find((s) => s.id === id);
  if (story === undefined) throw new Error(`no ${id} story`);
  const d = new BinaryTraceDecoder(
    new Uint8Array(readFileSync(fileURLToPath(storyUrl(story)))).buffer,
  );
  const model = new PaymentModel(
    {
      decoder: d,
      index: new TraceIndex(d),
      model: new TimelineModel(d),
      checkpoints: new CheckpointIndex(d),
    },
    story.focusTxn,
  );
  return new YardScene(model, width);
}

describe("the key's samples", () => {
  it("finds each element in the first frame that draws it, outside the alarm's veil where it can", () => {
    const scene = sceneOf("bug", 900);
    const samples = new YardKeySamples(scene, blank);
    for (const e of YARD_ELEMENTS) {
      const first = scene
        .all()
        .find((f) => legendSpots(scene, f.seq).some((s) => s.element === e));
      const s = samples.sample(e);
      if (first === undefined) {
        expect(s, e).toBeUndefined();
        continue;
      }
      expect(s, e).toBeDefined();
      if (s === undefined) continue;
      // The box is one the legend gives for the element at that frame.
      expect(
        legendSpots(scene, s.frame.seq).some(
          (l) => l.element === e && l.box.x === s.box.x && l.box.y === s.box.y,
        ),
        e,
      ).toBe(true);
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

  describe("drawing a sample", () => {
    const image = {} as CanvasImageSource;
    function setup() {
      const full = counting();
      let made = 0;
      const layer = (): Layer => {
        made++;
        return made === 1
          ? { ctx: full.ctx, image, resize: () => undefined }
          : {
              ctx: counting().ctx,
              image: {} as CanvasImageSource,
              resize: () => undefined,
            };
      };
      const scene = sceneOf("bug", 900);
      const samples = new YardKeySamples(scene, layer);
      const target = counting();
      const canvas = {
        width: 0,
        height: 0,
        style: {} as Record<string, string>,
        getContext: () => target.ctx,
      } as unknown as HTMLCanvasElement;
      return { scene, samples, full, target, canvas };
    }

    it("copies the element's crop of the whole frame onto the canvas, at the device pixel ratio", () => {
      const { scene, samples, full, target, canvas } = setup();
      expect(samples.draw("station", canvas, 120, 60, 2, PALETTE)).toBe(true);
      expect(canvas.width).toBe(240);
      expect(canvas.height).toBe(120);
      expect(canvas.style.width).toBe("120px");
      expect(canvas.style.height).toBe("60px");
      const copies = target.calls.get("drawImage") ?? [];
      expect(copies).toHaveLength(1);
      const [src, sx, sy, sw, sh, dx, dy, dw, dh] = copies[0] ?? [];
      expect(src).toBe(image);
      const s = samples.sample("station");
      if (s === undefined) throw new Error("no station sample");
      const crop = cropOf(
        s.box,
        2,
        scene.geometry.width,
        scene.geometry.height,
      );
      expect([sx, sy, sw, sh]).toEqual([
        crop.x * 2,
        crop.y * 2,
        crop.w * 2,
        crop.h * 2,
      ]);
      expect([dx, dy, dw, dh]).toEqual([0, 0, 240, 120]);
      // The whole frame was drawn once, on the off-screen layer.
      expect((full.calls.get("fillText") ?? []).length).toBeGreaterThan(0);
    });

    it("draws a frame once and reuses it until the frame, the pixel ratio, or the palette changes", () => {
      const { samples, full, canvas } = setup();
      const texts = () => (full.calls.get("fillText") ?? []).length;
      samples.draw("station", canvas, 120, 60, 1, PALETTE);
      const once = texts();
      samples.draw("station", canvas, 120, 60, 1, PALETTE);
      expect(texts()).toBe(once);
      samples.draw("station", canvas, 120, 60, 2, PALETTE);
      expect(texts()).toBeGreaterThan(once);
      const twice = texts();
      samples.draw("station", canvas, 120, 60, 2, { ...PALETTE });
      expect(texts()).toBeGreaterThan(twice);
    });

    it("draws nothing for an element the payment never draws, without a payment, or without a context", () => {
      const { samples, target, canvas } = setup();
      const never = YARD_ELEMENTS.find((e) => samples.sample(e) === undefined);
      if (never !== undefined)
        expect(samples.draw(never, canvas, 120, 60, 1, PALETTE)).toBe(false);
      expect(
        new YardKeySamples(null, blank).draw(
          "station",
          canvas,
          120,
          60,
          1,
          PALETTE,
        ),
      ).toBe(false);
      const dead = {
        width: 0,
        height: 0,
        style: {},
        getContext: () => null,
      } as unknown as HTMLCanvasElement;
      expect(samples.draw("station", dead, 120, 60, 1, PALETTE)).toBe(false);
      expect(target.calls.get("drawImage")).toBeUndefined();
    });
  });
});
