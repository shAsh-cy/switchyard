import type { Page } from "@playwright/test";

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

/** Console errors and uncaught exceptions of a page, for asserting there are none. */
export function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  return errors;
}
