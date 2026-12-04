import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ui = new URL(".", import.meta.url).pathname;

function views(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === "components" ? [] : views(p);
    return name.endsWith(".tsx") && !name.endsWith(".test.tsx") ? [p] : [];
  });
}

/** Raw controls a view may still render, with the reason. */
const ALLOWED: Readonly<Record<string, RegExp>> = {
  // The scrubber is a transparent range input laid over its density canvas.
  "recorder/Scrubber.tsx": /<input\s+type="range"\s+className="scrub/,
};

describe("views use the shared components for controls", () => {
  const files = views(ui);

  it("finds the views", () => {
    expect(files.length).toBeGreaterThan(10);
  });

  for (const file of files) {
    const name = relative(ui, file);
    it(`${name} renders no raw button, select, input, or textarea`, () => {
      let src = readFileSync(file, "utf8");
      const allowed = ALLOWED[name];
      if (allowed !== undefined) {
        expect(src, "the allowed control is still there").toMatch(allowed);
        src = src.replace(allowed, "");
      }
      expect(src).not.toMatch(/<(button|select|input|textarea)[\s>]/);
    });

    it(`${name} uses no retired control classes`, () => {
      const src = readFileSync(file, "utf8");
      expect(src).not.toMatch(/className=["{`][^"]*(?<![\w-])(btn|btn-primary|btn-icon|field|panel|label|tab|navlink|kbd)(?![\w-])/);
      expect(src).not.toMatch(/\btext-(dim|bad|warn)\b|var\(--(text-dim|bad|warn)\)/);
    });
  }
});
