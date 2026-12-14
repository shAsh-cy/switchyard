import { Store } from "../engine/session/store.ts";
import type { TimelinePalette } from "../engine/timeline/renderer.ts";

export type Theme = "dark" | "light";
const KEY = "switchyard.theme";

/** Holds the colour theme, persists it, and applies it to <html>. */
export class ThemeController {
  readonly theme: Store<Theme>;
  private readonly storage: Storage | null;

  constructor(storage: Storage | null) {
    this.storage = storage;
    const saved = storage?.getItem(KEY);
    this.theme = new Store<Theme>(saved === "light" ? "light" : "dark");
    this.apply();
  }

  toggle(): void {
    const next: Theme = this.theme.get() === "dark" ? "light" : "dark";
    this.storage?.setItem(KEY, next);
    // Apply before notifying, so subscribers that read the CSS tokens (the
    // timeline and scrubber canvases) see the new theme.
    this.apply(next);
    this.theme.set(next);
  }

  private apply(theme: Theme = this.theme.get()): void {
    document.documentElement.dataset.theme = theme;
  }
}

/** Reads timeline colours and the mono face from the design tokens of the active theme (src/ui/tokens.css). */
export function readPalette(el: Element = document.documentElement): TimelinePalette {
  const css = getComputedStyle(el);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  return {
    bg: v("--tl-bg", "#0b0e12"),
    laneBg: v("--tl-lane", "#10151b"),
    laneBgAlt: v("--tl-lane-alt", "#0d1116"),
    grid: v("--tl-grid", "#222a34"),
    text: v("--text", "#e7eaee"),
    textDim: v("--text-muted", "#a3adba"),
    lanes: [
      v("--lane-psp", "#7aa2ff"),
      v("--lane-switch", "#c792ea"),
      v("--lane-bank1", "#4fd1c5"),
      v("--lane-bank2", "#f08cc0"),
      v("--lane-bank-extra", "#cdb77e"),
    ],
    delivered: v("--tl-delivered", "#d5dbe3"),
    dropped: v("--tl-dropped", "#9aa4b2"),
    duplicate: v("--tl-duplicate", "#ff8a4c"),
    delayed: v("--tl-delayed", "#6cb6ff"),
    violation: v("--tl-violation", "#ff4d6d"),
    highlight: v("--tl-highlight", "#ffe14d"),
    halo: v("--tl-halo", "#0b0e12"),
    onHighlight: v("--tl-on-highlight", "#12161b"),
    playhead: v("--tl-playhead", "#e7eaee"),
    partition: v("--tl-partition", "rgba(108,182,255,0.12)"),
    crash: v("--tl-crash", "rgba(255,107,107,0.14)"),
    plate: v("--yard-plate", "#161c24"),
    track: v("--yard-track-off", "#5d6876"),
    aspects: {
      clear: v("--yard-clear", "#43d17e"),
      caution: v("--yard-caution", "#ffb547"),
      danger: v("--yard-danger", "#ff6b7f"),
      reversed: v("--yard-reversed", "#8fb8ff"),
      dark: v("--text-muted", "#a3adba"),
    },
    font: v("--font-code", "ui-monospace, monospace"),
  };
}
