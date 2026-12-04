import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("../index.css", import.meta.url), "utf8");

/** The hex tokens declared in the first rule whose selector contains selector. */
function tokens(selector: string): Map<string, string> {
  const start = css.indexOf(selector);
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
  return new Map([...body.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6});/gi)].map((m) => [m[1] ?? "", m[2] ?? ""]));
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

describe("theme contrast", () => {
  for (const theme of ['[data-theme="dark"]', '[data-theme="light"]']) {
    it(`control borders reach 3:1 on every surface in ${theme}`, () => {
      const t = tokens(theme);
      const border = t.get("control-border");
      expect(border).toBeDefined();
      for (const surface of ["bg", "surface", "surface-2"]) {
        const s = t.get(surface);
        expect(s).toBeDefined();
        expect(ratio(border ?? "", s ?? ""), surface).toBeGreaterThanOrEqual(3);
      }
    });
  }
});
