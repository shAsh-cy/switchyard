import type { Store } from "../../engine/session/store.ts";
import { CanvasYardRenderer, type Layer, type YardPalette, type YardRenderer } from "../../engine/yard/renderer.ts";
import type { Theme } from "../theme.ts";

/** Reads the yard's colours and the mono face from the design tokens of the active theme (src/ui/tokens.css). */
export function readYardPalette(el: Element = document.documentElement): YardPalette {
  const css = getComputedStyle(el);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  return {
    panel: v("--yard-panel", "#0c1015"),
    plate: v("--yard-plate", "#161c24"),
    text: v("--text", "#e7eaee"),
    muted: v("--text-muted", "#a3adba"),
    trackOff: v("--yard-track-off", "#5d6876"),
    trackOn: v("--yard-track-on", "#f4f1e4"),
    lampOff: v("--yard-lamp-off", "#2a323d"),
    clear: v("--yard-clear", "#43d17e"),
    caution: v("--yard-caution", "#ffb547"),
    danger: v("--yard-danger", "#ff6b7f"),
    reversed: v("--yard-reversed", "#8fb8ff"),
    car: v("--yard-car", "#dde3ea"),
    carText: v("--yard-car-text", "#0c1015"),
    dim: v("--yard-dim", "rgba(12, 16, 21, 0.72)"),
    select: v("--focus", "#7cc4ff"),
    font: v("--font-code", "ui-monospace, monospace"),
  };
}

/** A canvas outside the document that holds the yard's fixed parts. */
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
 * Hands `target` a renderer on `canvas`, the width of `wrap` whenever it
 * changes, and the theme's palette whenever the theme changes. Returns the
 * function that undoes it all, or null without a 2d context.
 */
export function attachYardCanvas(canvas: HTMLCanvasElement, wrap: HTMLElement, target: YardCanvasTarget, theme: Store<Theme>): (() => void) | null {
  const ctx = canvas.getContext("2d");
  if (ctx === null) return null;
  target.attach(new CanvasYardRenderer(ctx, canvasLayer()));
  const measure = () => {
    target.resize(wrap.clientWidth, window.devicePixelRatio || 1);
  };
  const paint = () => {
    target.setPalette(readYardPalette());
  };
  measure();
  paint();
  const ro = new ResizeObserver(measure);
  ro.observe(wrap);
  const stop = theme.subscribe(paint);
  return () => {
    ro.disconnect();
    stop();
    target.detach();
  };
}
