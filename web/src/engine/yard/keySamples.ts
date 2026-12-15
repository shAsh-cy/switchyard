import type { Box } from "../geometry.ts";
import { legendSpots, type YardElement } from "../model/yardLegend.ts";
import { CanvasYardRenderer, type Layer, type YardPalette } from "./renderer.ts";
import type { SceneFrame, YardScene } from "./scene.ts";

/** Where the key's sample of an element comes from: a frame of the payment's scene, and the element's box in it. */
export interface KeySample {
  readonly frame: SceneFrame;
  readonly box: Box;
}

/** Room around an element in its sample, in the yard's CSS pixels, so it is seen in its place. */
const MARGIN = 10;

/**
 * The key's drawn samples: each element of the yard as the yard's own
 * renderer draws it, cut from the payment on screen, so the key shows the
 * reader's yard rather than a second drawing of it. An element's sample is
 * the first frame that draws it, one outside the alarm's veil where there
 * is one. Frames are drawn whole onto an off-screen canvas, once per frame
 * a sample needs, and the element's box is copied from there.
 */
export class YardKeySamples {
  private readonly scene: YardScene | null;
  private readonly found = new Map<YardElement, KeySample>();
  private readonly full: Layer;
  private readonly renderer: CanvasYardRenderer;
  private drawn: { frame: SceneFrame; dpr: number; palette: YardPalette } | null = null;

  /** `layer` makes an off-screen canvas (canvasLayer in the view): one for the frame, one for its fixed parts. */
  constructor(scene: YardScene | null, layer: () => Layer) {
    this.scene = scene;
    this.full = layer();
    this.renderer = new CanvasYardRenderer(this.full.ctx, layer());
    this.renderer.setScene(scene);
    if (scene === null) return;
    for (const f of scene.all()) {
      for (const s of legendSpots(scene, f.seq)) {
        const had = this.found.get(s.element);
        // A frame under the veil only until one without it draws the element; the alarm has none.
        if (had === undefined || (had.frame.alarm && !f.alarm)) this.found.set(s.element, { frame: f, box: s.box });
      }
    }
  }

  /** The sample of an element, or undefined where the payment never draws it. */
  sample(e: YardElement): KeySample | undefined {
    return this.found.get(e);
  }

  /**
   * Draws element `e`'s sample on `canvas`, sized `w` x `h` CSS pixels at `dpr`: the element's box with a margin,
   * widened to the canvas's proportions and kept inside the yard. Returns false where the payment never draws it.
   */
  draw(e: YardElement, canvas: HTMLCanvasElement, w: number, h: number, dpr: number, palette: YardPalette): boolean {
    const s = this.found.get(e);
    const scene = this.scene;
    const ctx = canvas.getContext("2d");
    if (s === undefined || scene === null || ctx === null) return false;
    const g = scene.geometry;
    const d = this.drawn;
    if (d?.frame !== s.frame || d.dpr !== dpr || d.palette !== palette) {
      this.renderer.resize(g.width, g.height, dpr);
      this.renderer.setPalette(palette);
      this.renderer.render(s.frame, null, 1);
      this.drawn = { frame: s.frame, dpr, palette };
    }
    const crop = cropOf(s.box, w / h, g.width, g.height);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = `${String(w)}px`;
    canvas.style.height = `${String(h)}px`;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(this.full.image, crop.x * dpr, crop.y * dpr, crop.w * dpr, crop.h * dpr, 0, 0, canvas.width, canvas.height);
    return true;
  }
}

/** The part of a `width` x `height` yard a sample shows: `b` with a margin, at `aspect` (w / h), inside the yard. */
export function cropOf(b: Box, aspect: number, width: number, height: number): Box {
  let w = b.w + 2 * MARGIN;
  let h = b.h + 2 * MARGIN;
  if (w / h < aspect) w = h * aspect;
  else h = w / aspect;
  w = Math.min(w, width);
  h = Math.min(h, height);
  const x = Math.max(0, Math.min(width - w, b.x + b.w / 2 - w / 2));
  const y = Math.max(0, Math.min(height - h, b.y + b.h / 2 - h / 2));
  return { x, y, w, h };
}
