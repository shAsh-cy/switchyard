import { expect, test } from "@playwright/test";

// The yard's renderers on every frame of the bug story: the canvas renderer
// the recorder uses, and an SVG drawing of the same items (ADR 0022).

interface Result {
  readonly renderer: string;
  readonly sceneFrames: number;
  readonly meanMs: number;
  readonly p95Ms: number;
  readonly fps: number;
}

test("the yard draws every frame of the bug story within a 60 fps frame", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/?bench=yard");
  const result = page.locator("#bench-result");
  await expect(result).not.toHaveText("running", { timeout: 60_000 });
  const rs = JSON.parse((await result.textContent()) ?? "[]") as Result[];
  console.log(`yard benchmark: ${JSON.stringify(rs)}`);
  const canvas = rs.find((r) => r.renderer === "canvas");
  const svg = rs.find((r) => r.renderer === "svg");
  expect(canvas?.sceneFrames).toBeGreaterThan(50);
  expect(svg?.sceneFrames).toBe(canvas?.sceneFrames);
  expect(canvas?.p95Ms).toBeLessThan(16.7);
});
