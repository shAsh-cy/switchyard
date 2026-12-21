import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LAMP_TOKENS, LANE_TOKENS, TIMELINE_TOKENS, YARD_TOKENS, type Token } from "./theme.ts";

const css = readFileSync(new URL("./tokens.css", import.meta.url), "utf8");

/** The colour tokens declared in the rule whose selector list contains selector. */
function block(selector: string): string {
  const start = css.includes(`${selector} {`) ? css.indexOf(`${selector} {`) : css.indexOf(`${selector},`);
  if (start < 0) throw new Error(`no rule for ${selector}`);
  return css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
}

function hexTokens(selector: string): Map<string, string> {
  return new Map([...block(selector).matchAll(/--([\w-]+):\s*(#[0-9a-f]{6});/gi)].map((m) => [m[1] ?? "", (m[2] ?? "").toLowerCase()]));
}

function allColourTokens(selector: string): string[] {
  return [...block(selector).matchAll(/--([\w-]+):\s*(#|rgba\()/gi)].map((m) => m[1] ?? "");
}

/** WCAG 2 relative luminance of a #rrggbb colour. */
function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
}

/** A #rrggbb colour's hue in degrees and its HSL saturation, 0 to 1. */
function hueSat(hex: string): { h: number; s: number } {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const l = (max + min) / 2;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (d !== 0) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: (h * 60 + 360) % 360, s };
}

const hueGap = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
/** Below this saturation a colour reads as a grey, whatever its hue. */
const NEUTRAL_SAT = 0.2;
const MIN_HUE_GAP = 30;

const TEXT = 4.5;
const UI = 3;

const SURFACES = ["bg", "surface", "surface-2", "surface-3"];
const TL_SURFACES = ["tl-bg", "tl-lane", "tl-lane-alt"];
const TONES = ["ok", "warning", "violation", "muted"];
const YARD_SURFACES = ["yard-panel", "yard-plate"];
const YARD_ASPECTS = ["yard-clear", "yard-caution", "yard-danger", "yard-reversed"];
const LANES = ["lane-psp", "lane-switch", "lane-bank1", "lane-bank2", "lane-bank-extra"];

interface Pair {
  readonly fg: string;
  readonly bg: string;
  readonly min: number;
  readonly what: string;
}

const each = (fgs: readonly string[], bgs: readonly string[], min: number, what: string): Pair[] =>
  fgs.flatMap((fg) => bgs.map((bg) => ({ fg, bg, min, what })));

/** Every foreground and background pair the interface draws, with the WCAG AA minimum it must meet. */
const PAIRS: readonly Pair[] = [
  // Body text, muted text, links, and status text (Status) on every surface.
  ...each(["text", "text-muted", "accent", ...TONES], SURFACES, TEXT, "text on surface"),
  // Primary button label; pressed buttons and the current navigation tab.
  { fg: "accent-text", bg: "accent", min: TEXT, what: "primary button label" },
  // A disabled primary button: muted label on surface-2, in the control border.
  { fg: "text-muted", bg: "surface-2", min: TEXT, what: "disabled primary button label" },
  { fg: "control-border", bg: "surface-2", min: UI, what: "disabled primary button border" },
  { fg: "text", bg: "accent-bg", min: TEXT, what: "pressed button and current tab label" },
  { fg: "accent", bg: "accent-bg", min: UI, what: "pressed button border" },
  // Chips: the tone's text and border on the tone's background.
  ...TONES.map((t) => ({ fg: t, bg: `${t}-bg`, min: TEXT, what: "chip text and border" })),
  { fg: "accent", bg: "accent-bg", min: TEXT, what: "accent chip text and border" },
  // Text field and select contents sit on --bg; tooltips and sheets on raised surfaces.
  { fg: "text", bg: "bg", min: TEXT, what: "field text" },
  // Go syntax in the bug diffs, on context, header, added, and removed lines.
  ...each(["syn-keyword", "syn-func", "syn-type", "syn-literal"], ["bg", "surface-2", "ok-bg", "violation-bg"], TEXT, "diff syntax"),
  // Component boundaries: fields, secondary buttons, keys, the focus ring, primary buttons.
  ...each(["control-border", "focus", "accent", "violation"], SURFACES, UI, "component boundary"),
  // Timeline canvas: labels, lane accents, and event marks on the lane backgrounds.
  ...each(["text", "text-muted"], TL_SURFACES, TEXT, "timeline label"),
  ...each(LANES, TL_SURFACES, UI, "lane accent on lane background"),
  ...each(["tl-delivered", "tl-dropped", "tl-duplicate", "tl-delayed", "tl-violation", "tl-highlight", "tl-playhead"], TL_SURFACES, UI, "timeline mark"),
  // The scrubber draws violations and the playhead on the lane background.
  ...each(["tl-violation", "tl-playhead"], ["tl-lane"], UI, "scrubber mark"),
  // A freeze-frame step badge: its number on the highlight.
  { fg: "tl-on-highlight", bg: "tl-highlight", min: TEXT, what: "step badge number" },
  // The yard: labels and state names on the panel and the nameplates, the aspects as text and lamps, the track,
  // and a car's words on its body.
  ...each(["text", "text-muted", ...YARD_ASPECTS], YARD_SURFACES, TEXT, "yard label"),
  ...each(["yard-track-off", "yard-track-on", "yard-car", ...YARD_ASPECTS], ["yard-panel"], UI, "yard mark"),
  { fg: "yard-track-on", bg: "yard-track-off", min: UI, what: "lit track against unlit track" },
  { fg: "yard-car-text", bg: "yard-car", min: TEXT, what: "car label" },
  // A signal head: its lamp in the aspect's colour inside a housing of the plates' colour; the housing, its post, and
  // the edges of the plates in the muted colour on the panel. The points' plate is filled with the panel.
  ...each(YARD_ASPECTS, ["yard-plate"], UI, "signal lamp in its head"),
  { fg: "text-muted", bg: "yard-panel", min: UI, what: "signal head, its post, and a plate's edge" },
  // The train graph in the yard's palette: its lanes' track, its state chips and dots and delivered replies in their
  // signal colours on the lanes, and the lane accents on the nameplates in its gutter.
  ...each(["yard-track-off", ...YARD_ASPECTS], TL_SURFACES, UI, "train graph mark"),
  ...each(LANES, ["yard-plate"], UI, "lane accent on a nameplate"),
  // The header, footer, and phone tab bar are the yard's panel; the current view is a plate over a lit track.
  ...each(["focus", "control-border"], YARD_SURFACES, UI, "focus ring and hovered link on the panel"),
  // The yard's own focus and selection ring (Yard.tsx), in the lit track's colour.
  ...each(["yard-track-on"], YARD_SURFACES, UI, "focus and selection ring on the yard"),
  { fg: "yard-track-on", bg: "yard-plate", min: UI, what: "lit track under the current view" },
  { fg: "accent", bg: "yard-panel", min: UI, what: "primary button on a board" },
  ...each(YARD_ASPECTS, SURFACES, UI, "a lamp or a detection bar's edge on a card"),
  // The departure board: its letters on the split-flap tiles, and the tiles on the board's rows, plain and lit, so the
  // face of fixed cells reads in both themes.
  { fg: "board-text", bg: "board-tile", min: TEXT, what: "board tile text" },
  ...each(["board-tile"], YARD_SURFACES, UI, "board tile on its row"),
];

/** Colour tokens that carry no information and are exempt, with the reason. */
const DECORATIVE: Readonly<Record<string, string>> = {
  border: "separates panels and rows that carry no state",
  "tl-grid": "ruler grid lines and the density histogram behind the scrubber",
  "tl-partition": "band fill; the band also has a dashed outline and a label",
  "tl-crash": "band fill; the band also has a dashed outline and a label",
  "tl-halo": "outline that parts the causal chain's line from the lines it crosses; the line itself is a tested mark",
  "elev-1": "shadow",
  "elev-2": "shadow",
  "elev-3": "shadow",
  scrim: "backdrop behind a modal sheet",
  "yard-lamp-off": "an unlit lamp; the state's name beside it says there is no record",
  "yard-dim": "veil over the yard behind a violation's isolated route; what it dims is tested under it below",
};

const THEMES = ['[data-theme="dark"]', '[data-theme="light"]'] as const;

describe("theme contrast (WCAG AA)", () => {
  it("both themes define the same colour tokens", () => {
    expect(allColourTokens(THEMES[1]).sort()).toEqual(allColourTokens(THEMES[0]).sort());
  });

  it("every colour token is in a tested pair or listed as decorative", () => {
    const tested = new Set(PAIRS.flatMap((p) => [p.fg, p.bg]));
    for (const name of allColourTokens(THEMES[0])) {
      expect(tested.has(name) || name in DECORATIVE, `--${name} is neither tested nor decorative`).toBe(true);
    }
  });

  for (const theme of THEMES) {
    it(`every pair in use meets its minimum in ${theme}`, () => {
      const t = hexTokens(theme);
      const failures: string[] = [];
      for (const p of PAIRS) {
        const fg = t.get(p.fg);
        const bg = t.get(p.bg);
        expect(fg, `--${p.fg}`).toBeDefined();
        expect(bg, `--${p.bg}`).toBeDefined();
        const r = ratio(fg ?? "", bg ?? "");
        if (r < p.min) failures.push(`${p.what}: --${p.fg} on --${p.bg} is ${r.toFixed(2)}:1, needs ${p.min}:1`);
      }
      expect(failures).toEqual([]);
    });
  }

  // Under a violation the yard is veiled with --yard-dim (an rgba over the panel); what stays under the veil keeps 3:1
  // to the veiled panel: the track, the cars, the lamps, and the plates' edges and words.
  for (const theme of THEMES) {
    it(`keeps the yard's dimmed marks at 3:1 under the alarm's veil in ${theme}`, () => {
      const t = hexTokens(theme);
      const veil = /--yard-dim:\s*rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/.exec(block(theme));
      expect(veil, "--yard-dim").not.toBeNull();
      const [r, g, b, a] = (veil ?? []).slice(1).map(Number) as [number, number, number, number];
      const over = (hex: string) =>
        `#${[1, 3, 5].map((i, k) => Math.round(parseInt(hex.slice(i, i + 2), 16) * (1 - a) + ([r, g, b][k] ?? 0) * a).toString(16).padStart(2, "0")).join("")}`;
      const panel = over(t.get("yard-panel") ?? "");
      const failures: string[] = [];
      for (const fg of ["yard-track-off", "yard-track-on", "yard-car", "text", "text-muted", ...YARD_ASPECTS]) {
        const v = ratio(over(t.get(fg) ?? ""), panel);
        if (v < UI) failures.push(`dimmed --${fg} on the dimmed panel is ${v.toFixed(2)}:1, needs ${UI}:1`);
      }
      expect(failures).toEqual([]);
    });
  }

  it("defines every token a canvas reads in both themes, so no theme falls back to another's colour", () => {
    const declared = (selector: string) => new Set([...block(selector).matchAll(/(--[\w-]+):/g)].map((m) => m[1] ?? ""));
    // Tokens of the plain :root rule (type, spacing, motion) apply to both themes.
    const shared = declared(":root");
    const read: readonly Token[] = [...Object.values(TIMELINE_TOKENS), ...LANE_TOKENS, ...Object.values(LAMP_TOKENS), ...Object.values(YARD_TOKENS)];
    for (const theme of THEMES) {
      const own = declared(theme);
      const missing = read.filter((name) => !own.has(name) && !shared.has(name));
      expect(missing, theme).toEqual([]);
    }
  });

  it("lane accents keep clear of the signal hues, and of each other, in each theme", () => {
    // A lane accent never reads as a status: its hue is at least 30 degrees from every signal colour's, or it is a
    // near grey. Chromatic accents are as far from each other.
    const signals = [...YARD_ASPECTS, "ok", "warning", "violation"];
    for (const theme of THEMES) {
      const t = hexTokens(theme);
      const hsl = (name: string) => hueSat(t.get(name) ?? "#000000");
      const chromatic = LANES.filter((l) => hsl(l).s >= NEUTRAL_SAT);
      expect(chromatic.length, theme).toBeGreaterThanOrEqual(4);
      for (const l of chromatic) {
        for (const s of signals) expect(hueGap(hsl(l).h, hsl(s).h), `${theme}: --${l} against --${s}`).toBeGreaterThanOrEqual(MIN_HUE_GAP);
      }
      for (const [i, a] of chromatic.entries()) {
        for (const b of chromatic.slice(i + 1)) expect(hueGap(hsl(a).h, hsl(b).h), `${theme}: --${a} against --${b}`).toBeGreaterThanOrEqual(MIN_HUE_GAP);
      }
    }
  });

  it("lane accents are distinct from each other in each theme", () => {
    for (const theme of THEMES) {
      const t = hexTokens(theme);
      const colours = LANES.map((l) => t.get(l));
      expect(new Set(colours).size, theme).toBe(LANES.length);
    }
  });
});
