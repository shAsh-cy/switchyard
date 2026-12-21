import { expect, type Page } from "@playwright/test";
import { CANVAS_SIZES } from "../src/engine/timeline/canvasSizes.ts";
import { BADGE_GAP, diamondDistance, nearestOnSegment } from "../src/engine/timeline/labels.ts";
import type { LayoutProbe } from "../src/engine/timeline/renderer.ts";

/** Screenshots go here, named view-state-width-theme.png. */
export const SHOTS = "test-results/screenshots";

export const SIZES = [
  { width: 1440, height: 900 },
  { width: 1366, height: 768 },
  { width: 390, height: 844 },
] as const;

export const THEMES = ["dark", "light"] as const;
export type ThemeName = (typeof THEMES)[number];

/** Switches the theme with the theme button, without reloading, so live state survives. */
export async function setTheme(page: Page, theme: ThemeName): Promise<void> {
  const now = await page.evaluate(() => document.documentElement.dataset.theme ?? "dark");
  if (now === theme) return;
  await page.getByRole("button", { name: `Switch to ${theme} theme` }).click();
  await page.waitForFunction((t) => document.documentElement.dataset.theme === t, theme);
}

/**
 * Moves the test pointer off every control (to the right edge, just under
 * the header), so a capture never shows a hover state left by the last click.
 */
export async function parkPointer(page: Page): Promise<void> {
  const size = page.viewportSize();
  if (size === null) return;
  await page.mouse.move(size.width - 1, 52);
}

/**
 * Captures the current page at every size in both themes, without reloading.
 * `settle` runs after each resize, for example to wait for a layout or a canvas.
 */
export async function captureAll(page: Page, view: string, state: string, settle: () => Promise<void> = () => Promise.resolve()): Promise<void> {
  for (const theme of THEMES) {
    await setTheme(page, theme);
    for (const size of SIZES) {
      await page.setViewportSize(size);
      await settle();
      await parkPointer(page);
      // Let the resize observers and canvases repaint.
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      await page.screenshot({ path: `${SHOTS}/${view}-${state}-${String(size.width)}-${theme}.png`, fullPage: true });
    }
  }
  await setTheme(page, "dark");
  await page.setViewportSize(SIZES[0]);
}

/**
 * The recorder's timeline canvas, where one is shown, is one of the sizes the layout tests draw (CANVAS_SIZES), so a
 * state a screenshot captures is a state the tests check.
 */
export async function expectKnownCanvas(page: Page, screen: number, where: string): Promise<void> {
  const size = await page.evaluate(() => {
    const c = document.querySelector("canvas[role=img]");
    return c === null ? null : `${String(c.clientWidth)}x${String(c.clientHeight)}`;
  });
  if (size === null) return;
  const known = CANVAS_SIZES.filter((s) => s.screen.width === screen).map((s) => `${String(s.width)}x${String(s.height)}`);
  expect(known, `the timeline canvas at ${where}`).toContain(size);
}

/** Console errors and uncaught exceptions of a page, for asserting there are none. */
export function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  return errors;
}

/** What the timeline drew in its last frame, from the tests' build (VITE_LAYOUT_PROBE, playwright.config.ts). */
export async function layoutProbe(page: Page): Promise<LayoutProbe> {
  // The graph draws only while its canvas is on screen, and first once the page is idle (ADR 0028): bring it into
  // view, wait for an idle moment, then two frames, so a resize or a fit scheduled by the last step has been drawn.
  // The page's scroll is put back after, so a screenshot that follows shows what it would have.
  const y = await page.evaluate(() => window.scrollY);
  await page.locator("canvas[role=img]").first().scrollIntoViewIfNeeded();
  const read = () => page.evaluate(() => (window as Window & { __switchyardLayoutProbe?: () => unknown }).__switchyardLayoutProbe?.() ?? null);
  await expect.poll(read, { message: "the timeline's layout probe: the e2e app is built with VITE_LAYOUT_PROBE=1" }).not.toBeNull();
  await page.evaluate(() => new Promise((r) => { requestIdleCallback(() => { requestAnimationFrame(() => requestAnimationFrame(r)); }, { timeout: 1000 }); }));
  const probe = await read();
  await page.evaluate((top) => { window.scrollTo(0, top); }, y);
  return probe as LayoutProbe;
}

/**
 * The freeze-frame's step badges as the browser drew them: no two closer than BADGE_GAP; none
 * within BADGE_GAP of the violation's diamond or the focus ring around it, of the playhead's line or the violation's,
 * or of a clock other than the one of its own event, which it sits on; none on an arrowhead or a label. The unit tests
 * check the same rules over a recording context; this checks the page a reader sees, at its canvas size, fonts and
 * device pixel ratio.
 */
export async function expectBadgesClear(page: Page, where: string): Promise<void> {
  const p = await layoutProbe(page);
  const size = await page.evaluate(() => {
    const c = document.querySelector("canvas[role=img]");
    return c === null ? null : { width: c.clientWidth, height: c.clientHeight };
  });
  expect(size, `${where}: the probe's canvas is the one shown`).toEqual({ width: p.size.width, height: p.size.height });
  expect(p.badges.length, `${where}: the freeze-frame's step badges`).toBeGreaterThan(0);
  const failures: string[] = [];
  const at = (b: { n: number }) => `badge ${String(b.n)}`;
  p.badges.forEach((b, i) => {
    for (const q of p.badges.slice(i + 1)) {
      const gap = Math.hypot(b.x - q.x, b.y - q.y) - b.r - q.r;
      if (gap < BADGE_GAP - 0.01) failures.push(`${at(b)} and ${at(q)} ${gap.toFixed(1)} px apart`);
    }
    for (const v of p.violations) {
      const gap = Math.min(diamondDistance(v, b.x, b.y), Math.hypot(b.x - v.x, b.y - v.y) - v.ring) - b.r;
      if (gap < BADGE_GAP - 0.01) failures.push(`${at(b)} ${gap.toFixed(1)} px from the violation`);
    }
    for (const l of p.lines) {
      const gap = Math.abs(b.x - l.x) - l.half - b.r;
      if (gap < BADGE_GAP - 0.01) failures.push(`${at(b)} ${gap.toFixed(1)} px from the line at ${l.x.toFixed(1)}`);
    }
    for (const c of p.clocks) {
      const dist = Math.hypot(b.x - c.x, b.y - c.y);
      if (dist > 0.5 && dist - b.r - c.r < BADGE_GAP - 0.01) failures.push(`${at(b)} ${(dist - b.r - c.r).toFixed(1)} px from the clock at ${c.x.toFixed(0)},${c.y.toFixed(0)}`);
    }
    for (const h of p.heads) {
      const n = nearestOnSegment(h, b.x, b.y);
      if (Math.hypot(n.x - b.x, n.y - b.y) < b.r + h.half) failures.push(`${at(b)} on the arrowhead at ${h.x0.toFixed(0)},${h.y0.toFixed(0)}`);
    }
    for (const t of p.labels) {
      const near = { x: Math.max(t.box.x, Math.min(t.box.x + t.box.w, b.x)), y: Math.max(t.box.y, Math.min(t.box.y + t.box.h, b.y)) };
      if (Math.hypot(near.x - b.x, near.y - b.y) < b.r) failures.push(`${at(b)} on the label "${t.text}"`);
    }
  });
  expect(failures, where).toEqual([]);
}
