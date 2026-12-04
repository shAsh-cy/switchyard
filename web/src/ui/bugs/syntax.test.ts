import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LINE_BG, SYNTAX } from "./DiffView.tsx";

const css = readFileSync(new URL("../tokens.css", import.meta.url), "utf8");

/** The #rrggbb tokens of the dark (default) or light theme. */
function theme(name: "dark" | "light"): Map<string, string> {
  const at = css.indexOf(name === "dark" ? ':root,\n[data-theme="dark"] {' : '[data-theme="light"] {');
  if (at < 0) throw new Error(`no ${name} block`);
  const body = css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at));
  return new Map([...body.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6});/gi)].map((m) => [`--${m[1] ?? ""}`, (m[2] ?? "").toLowerCase()]));
}

function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a: string, b: string): number {
  const [hi = 0, lo = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe("diff syntax colours", () => {
  for (const name of ["dark", "light"] as const) {
    const t = theme(name);
    const backgrounds = [...new Set(Object.values(LINE_BG))];
    for (const fg of [...Object.values(SYNTAX), "--text"]) {
      for (const bg of backgrounds) {
        it(`${fg} on ${bg} meets 4.5:1 in the ${name} theme`, () => {
          const f = t.get(fg);
          const b = t.get(bg);
          expect(f, fg).toBeDefined();
          expect(b, bg).toBeDefined();
          expect(ratio(f ?? "", b ?? "")).toBeGreaterThanOrEqual(4.5);
        });
      }
    }
  }
});
