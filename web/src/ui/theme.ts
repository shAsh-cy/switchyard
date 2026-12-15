import { Store } from "../engine/session/store.ts";
import type { TimelinePalette } from "../engine/timeline/renderer.ts";

export type Theme = "dark" | "light";
const KEY = "switchyard.theme";

/** The operating system's colour preference: a MediaQueryList for (prefers-color-scheme: light). */
export type SchemeQuery = Pick<MediaQueryList, "matches" | "addEventListener">;

/**
 * Holds the colour theme, persists the reader's choice, and applies it to
 * <html>. With no saved choice the theme follows the operating system's
 * preference, and changes with it; a saved choice wins.
 */
export class ThemeController {
  readonly theme: Store<Theme>;
  private readonly storage: Storage | null;
  private chosen: boolean;

  constructor(storage: Storage | null, scheme: SchemeQuery | null = null) {
    this.storage = storage;
    const saved = storage?.getItem(KEY);
    this.chosen = saved === "light" || saved === "dark";
    const preferred: Theme = scheme?.matches === true ? "light" : "dark";
    this.theme = new Store<Theme>(saved === "light" || saved === "dark" ? saved : preferred);
    this.apply();
    scheme?.addEventListener("change", (e) => {
      if (!this.chosen) this.set(e.matches ? "light" : "dark");
    });
  }

  toggle(): void {
    const next: Theme = this.theme.get() === "dark" ? "light" : "dark";
    this.storage?.setItem(KEY, next);
    this.chosen = true;
    this.set(next);
  }

  private set(next: Theme): void {
    // Apply before notifying, so subscribers that read the CSS tokens (the
    // timeline and scrubber canvases) see the new theme.
    this.apply(next);
    this.theme.set(next);
  }

  private apply(theme: Theme = this.theme.get()): void {
    document.documentElement.dataset.theme = theme;
  }
}

/** A design token's name, as declared in src/ui/tokens.css. */
export type Token = `--${string}`;

/**
 * Reads design tokens of the active theme (src/ui/tokens.css) by the names
 * given: the one reader of tokens for every canvas. There are no fallback
 * values: contrast.test.ts checks that every token read here is defined in
 * both themes, so a missing one fails the build instead of drawing one
 * theme's colour in the other.
 */
export function readTokens<K extends string>(names: Readonly<Record<K, Token>>, el: Element = document.documentElement): Record<K, string> {
  const css = getComputedStyle(el);
  const out = {} as Record<K, string>;
  for (const key of Object.keys(names) as K[]) out[key] = css.getPropertyValue(names[key]).trim();
  return out;
}

/** readTokens for a list of names, in their order. */
function readTokenList(names: readonly Token[], el: Element): string[] {
  const css = getComputedStyle(el);
  return names.map((n) => css.getPropertyValue(n).trim());
}

/** The lane accents by node, psp first (DESIGN.md, Lane colours); a bank after bank2 takes the last. */
export const LANE_TOKENS = ["--lane-psp", "--lane-switch", "--lane-bank1", "--lane-bank2", "--lane-bank-extra"] as const satisfies readonly Token[];

/** The lane accent of a node by its lane name (psp, switch, bank1, ...), as a CSS colour for SVG and HTML. */
export function laneColor(lane: string): string {
  const named = LANE_TOKENS.find((t) => t === `--lane-${lane}`);
  return `var(${named ?? "--lane-bank-extra"})`;
}

/** The tokens the timeline and the scrubber draw with. */
export const TIMELINE_TOKENS = {
  bg: "--tl-bg",
  laneBg: "--tl-lane",
  laneBgAlt: "--tl-lane-alt",
  grid: "--tl-grid",
  text: "--text",
  textDim: "--text-muted",
  delivered: "--tl-delivered",
  dropped: "--tl-dropped",
  duplicate: "--tl-duplicate",
  delayed: "--tl-delayed",
  violation: "--tl-violation",
  highlight: "--tl-highlight",
  halo: "--tl-halo",
  onHighlight: "--tl-on-highlight",
  playhead: "--tl-playhead",
  partition: "--tl-partition",
  crash: "--tl-crash",
  plate: "--yard-plate",
  track: "--yard-track-off",
  clear: "--yard-clear",
  caution: "--yard-caution",
  danger: "--yard-danger",
  reversed: "--yard-reversed",
  font: "--font-code",
} as const satisfies Readonly<Record<string, Token>>;

/** The hunt board's lamps: the yard's aspects, so a seed's run reads as a run through the yard. */
export const LAMP_TOKENS = {
  off: "--yard-lamp-off",
  clear: "--yard-clear",
  lit: "--yard-track-on",
  danger: "--yard-danger",
} as const satisfies Readonly<Record<string, Token>>;

/** The tokens the yard draws with, by YardPalette field (engine/yard/renderer.ts). */
export const YARD_TOKENS = {
  panel: "--yard-panel",
  plate: "--yard-plate",
  text: "--text",
  muted: "--text-muted",
  trackOff: "--yard-track-off",
  trackOn: "--yard-track-on",
  lampOff: "--yard-lamp-off",
  clear: "--yard-clear",
  caution: "--yard-caution",
  danger: "--yard-danger",
  reversed: "--yard-reversed",
  car: "--yard-car",
  carText: "--yard-car-text",
  dim: "--yard-dim",
  select: "--focus",
  font: "--font-code",
} as const satisfies Readonly<Record<string, Token>>;

/** Reads timeline colours and the mono face from the design tokens of the active theme. */
export function readPalette(el: Element = document.documentElement): TimelinePalette {
  const t = readTokens(TIMELINE_TOKENS, el);
  const lanes = readTokenList(LANE_TOKENS, el);
  return {
    bg: t.bg,
    laneBg: t.laneBg,
    laneBgAlt: t.laneBgAlt,
    grid: t.grid,
    text: t.text,
    textDim: t.textDim,
    lanes,
    delivered: t.delivered,
    dropped: t.dropped,
    duplicate: t.duplicate,
    delayed: t.delayed,
    violation: t.violation,
    highlight: t.highlight,
    halo: t.halo,
    onHighlight: t.onHighlight,
    playhead: t.playhead,
    partition: t.partition,
    crash: t.crash,
    plate: t.plate,
    track: t.track,
    aspects: { clear: t.clear, caution: t.caution, danger: t.danger, reversed: t.reversed, dark: t.textDim },
    font: t.font,
  };
}
