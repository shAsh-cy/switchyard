import type { Store } from "../../engine/session/store.ts";
import type { Layer, YardPalette, YardRenderer } from "../../engine/yard/renderer.ts";
import { YARD_TOKENS, readTokens, type Theme } from "../theme.ts";

/** Reads the yard's colours and the mono face from the design tokens of the active theme (src/ui/tokens.css). */
export function readYardPalette(el: Element = document.documentElement): YardPalette {
  return readTokens(YARD_TOKENS, el);
}

/** A canvas outside the document that holds the yard's fixed parts, or the parts a move does not change. */
export function canvasLayer(): Layer {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (ctx === null) throw new Error("no 2d context for the yard's layer");
  return {
    ctx,
    image: canvas,
    resize: (w, h) => {
      canvas.width = w;
      canvas.height = h;
    },
  };
}

/** What draws a yard on a canvas: the recorder's stage or the legend's. */
export interface YardCanvasTarget {
  attach(renderer: YardRenderer): void;
  detach(): void;
  resize(width: number, dpr: number): void;
  setPalette(palette: YardPalette): void;
}

/**
 * Sizes the canvas as the renderer does (CanvasYardRenderer.resize) and draws nothing: the yard's stand-in until its
 * renderer has loaded, so the yard has its height in the first frame and nothing under it moves.
 */
function sizer(canvas: HTMLCanvasElement): YardRenderer {
  const none = () => undefined;
  return {
    resize: (w, h, dpr) => {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = `${String(w)}px`;
      canvas.style.height = `${String(h)}px`;
    },
    setScene: none,
    setPalette: none,
    setSelection: none,
    render: none,
  };
}

/**
 * Hands `target` a renderer on `canvas`, the width of `wrap` whenever it
 * changes, and the theme's palette whenever the theme changes. The renderer
 * is loaded on first use, off the page's first script; until it is, a
 * stand-in gives the canvas its size. Returns the function that undoes it
 * all, or null without a 2d context.
 */
export function attachYardCanvas(canvas: HTMLCanvasElement, wrap: HTMLElement, target: YardCanvasTarget, theme: Store<Theme>): (() => void) | null {
  const ctx = canvas.getContext("2d");
  if (ctx === null) return null;
  let live = true;
  const measure = () => {
    target.resize(wrap.clientWidth, window.devicePixelRatio || 1);
  };
  // Read where the canvas is, so a token the yard sets for itself (its focus colour) is the one drawn.
  const paint = () => {
    target.setPalette(readYardPalette(wrap));
  };
  target.attach(sizer(canvas));
  measure();
  const ro = new ResizeObserver(measure);
  ro.observe(wrap);
  const stop = theme.subscribe(paint);
  void import("../../engine/yard/renderer.ts").then(({ CanvasYardRenderer }) => {
    if (!live) return;
    target.attach(new CanvasYardRenderer(ctx, canvasLayer(), canvasLayer()));
    paint();
  });
  return () => {
    live = false;
    ro.disconnect();
    stop();
    target.detach();
  };
}
