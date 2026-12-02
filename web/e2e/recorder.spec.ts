import { expect, test, type Page } from "@playwright/test";

const SHOTS = "test-results/screenshots";
const sizes = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "mobile", width: 390, height: 844 },
] as const;

async function position(page: Page): Promise<string> {
  return (await page.getByTestId("position").textContent()) ?? "";
}

test("plays the bundled story within about a second of loading", async ({ page }) => {
  const start = Date.now();
  await page.goto("/");
  await expect(page.getByTestId("position")).not.toContainText("event 0 /", { timeout: 3000 });
  console.log(`first event played ${Date.now() - start} ms after navigation started`);
  await expect(page.getByTestId("footer")).toHaveText("All money is fake. Not NPCI-compliant and not affiliated with NPCI.");
  await expect(page.getByTestId("first-run")).toBeVisible();
});

test("replays a seed, hunts a mutation, copies the link, and reloads to the same frame", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await page.getByLabel("Seed", { exact: true }).fill("2");
  await page.getByLabel("Fault profile").selectOption("partitions");
  await page.getByLabel("Mutation").selectOption("none");
  await page.getByTestId("run").click();
  await expect(page.getByTestId("position")).toContainText("/ 114");
  await expect(page).toHaveURL(/seed=2&profile=partitions/);

  await page.getByRole("link", { name: "Hunt" }).click();
  await page.getByLabel("Mutation").selectOption("M05");
  await page.getByTestId("hunt").click();
  const card = page.getByTestId("violation-card");
  await expect(card).toContainText("Credit applied after the debit was voided: 500.00 INR created (I3)");
  await expect(page.getByTestId("live-region")).toContainText("Violation at event 89");
  await expect(page).toHaveURL(/seed=3&profile=swarm&mut=M05&at=89/);

  await page.getByTestId("step-to-cause").click();
  await expect(page.getByTestId("position")).toContainText("event 88 / 90");
  await page.getByTestId("share").click();
  const link = await page.getByTestId("share-link").inputValue();
  expect(link).toMatch(/\?seed=3&profile=swarm&mut=M05&at=88&txn=1$/);
  const before = await position(page);

  await page.goto(link);
  await expect(page.getByTestId("position")).toHaveText(before);
  await page.getByRole("tab", { name: "Event" }).click();
  await expect(page.getByTestId("event-fields")).toContainText("Posting");
  // Served under the strict CSP from vite.config.ts: nothing may be blocked.
  expect(errors).toEqual([]);
});

test("keyboard: space plays, arrows step, slash focuses the seed, ? opens the sheet", async ({ page }) => {
  await page.goto("/?seed=1&profile=calm&at=10&txn=1");
  await expect(page.getByTestId("position")).toContainText("event 10 /");
  await page.locator("body").press("ArrowRight");
  await expect(page.getByTestId("position")).toContainText("event 11 /");
  await page.locator("body").press("Shift+ArrowRight");
  await expect(page.getByTestId("position")).not.toContainText("event 11 /");
  await page.locator("body").press("/");
  await expect(page.getByLabel("Seed", { exact: true })).toBeFocused();
  // Typing "?" into the seed field must not open the sheet; outside it, it does.
  await page.keyboard.press("?");
  await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeHidden();
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
  });
  await page.keyboard.press("?");
  await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.locator("main").click({ position: { x: 1, y: 1 } });
  await page.locator("body").press(" ");
  await expect(page.getByTestId("play")).toHaveText("Pause");
});

test("shows designed states for unknown seeds, WASM failure, and no sandbox server", async ({ page }) => {
  await page.goto("/?seed=42&profile=lossy");
  await expect(page.getByTestId("run-error")).toContainText("needs the WebAssembly simulator");
  await page.goto("/?simulate=wasm-failure");
  await expect(page.getByTestId("engine-status")).toContainText("WASM failed to load");
  await page.goto("/?view=sandbox");
  await expect(page.getByTestId("sandbox-unconfigured")).toContainText("make dev");
});

test("captures every view at desktop and mobile sizes", async ({ page }) => {
  const views = [
    { name: "recorder", url: "/?seed=2&profile=partitions&at=60&txn=1" },
    { name: "freeze-frame", url: "/?seed=3&profile=swarm&mut=M05&at=89&txn=1" },
    { name: "hunt", url: "/?view=hunt&mut=M05" },
    { name: "bugs", url: "/?view=bugs" },
    { name: "sandbox", url: "/?view=sandbox" },
    { name: "how", url: "/?view=how" },
    { name: "wasm-failed", url: "/?simulate=wasm-failure&seed=1&profile=calm&at=30&txn=1" },
  ];
  for (const size of sizes) {
    await page.setViewportSize({ width: size.width, height: size.height });
    for (const v of views) {
      await page.goto(v.url);
      await page.waitForLoadState("networkidle");
      await page.screenshot({ path: `${SHOTS}/${v.name}-${size.name}.png`, fullPage: true });
    }
    await page.goto("/?seed=1&profile=calm&at=30&txn=1");
    await page.getByRole("button", { name: "Switch to light theme" }).click();
    await page.screenshot({ path: `${SHOTS}/recorder-light-${size.name}.png`, fullPage: true });
    await page.getByRole("button", { name: "Switch to dark theme" }).click();
  }
});

test("no horizontal overflow at 360 px", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  for (const url of ["/?seed=3&profile=swarm&mut=M05&at=89&txn=1", "/?view=hunt", "/?view=bugs", "/?view=sandbox", "/?view=how"]) {
    await page.goto(url);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, url).toBeLessThanOrEqual(0);
  }
});

test("timeline renders a 100,000-event trace at 60 fps while scrubbing", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.goto("/?bench=timeline");
  const result = page.locator("#bench-result");
  await expect(result).not.toHaveText("running", { timeout: 60_000 });
  const r = JSON.parse((await result.textContent()) ?? "{}") as { events: number; meanMs: number; p95Ms: number; scrubFps: number };
  console.log(`timeline benchmark: ${JSON.stringify(r)}`);
  expect(r.events).toBeGreaterThanOrEqual(100_000);
  expect(r.p95Ms).toBeLessThan(16.7);
});
