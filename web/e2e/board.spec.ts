import { expect, test, type Page } from "@playwright/test";
import { story } from "./stories.ts";

// The departure board's split-flap face: only the row that changes flips, the flip has ended 300 ms after the step,
// the paused view then reads as plain text, reduced motion changes the words at once, and every key that goes to an
// event looks the same.

const clean = story("clean");
/** The event before the one that sends the clean story's ninth message of its payment: a new row flips in. */
const BEFORE_SEND = 26;

async function open(page: Page, at: number): Promise<void> {
  await page.addInitScript(() => { localStorage.setItem("switchyard.firstRun", "done"); });
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto(`/?seed=${clean.seed}&profile=${clean.profile}&at=${String(at)}&txn=${clean.focusTxn}`);
  await expect(page.locator("#event-table table")).toBeVisible({ timeout: 20_000 });
}

async function step(page: Page, to: number): Promise<void> {
  await page.getByRole("button", { name: "Next event" }).click();
  await expect(page.getByTestId("position")).toHaveAttribute("data-seq", String(to));
}

/**
 * The board's running flap animations and when the last one ends, in milliseconds from its start. A finished flap
 * stays listed, filled at its end state, so only the running ones count.
 */
function flaps(page: Page) {
  return page.evaluate(() => {
    const own = document.getAnimations().filter((a) => a instanceof CSSAnimation && a.playState === "running" && (a.effect as KeyframeEffect | null)?.target?.closest(".board") != null);
    return { count: own.length, end: Math.max(0, ...own.map((a) => Number(a.effect?.getComputedTiming().endTime ?? 0))) };
  });
}

test("a step flips only the changed row, settles within 300 ms, and leaves the words readable", async ({ page }) => {
  await open(page, BEFORE_SEND);
  await page.waitForTimeout(400);
  await step(page, BEFORE_SEND + 1);
  const running = await flaps(page);
  expect(running.count).toBeGreaterThan(0);
  expect(running.end).toBeLessThanOrEqual(300);
  const rows = await page.locator("#event-table [data-flip='true']").evaluateAll((cells) => new Set(cells.map((c) => c.closest("tr")?.getAttribute("aria-rowindex"))).size);
  expect(rows).toBe(1);
  await page.waitForTimeout(350);
  expect((await flaps(page)).count).toBe(0);
  // Settled, every leaf of a flip is clear: the cells show the new characters alone.
  const leaves = await page.locator("#event-table .flap-leaf").evaluateAll((ls) => ls.map((l) => getComputedStyle(l).opacity));
  expect(leaves.length).toBeGreaterThan(0);
  expect(leaves.every((o) => o === "0")).toBe(true);
  const current = page.locator("#event-table tr[aria-current='true']");
  await expect(current.locator(".board-flap").first()).toHaveAttribute("data-text", /\d/);
});

test("under reduced motion the words change without a flip", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page, BEFORE_SEND);
  await step(page, BEFORE_SEND + 1);
  expect((await flaps(page)).count).toBe(0);
  const leaves = await page.locator("#event-table .flap-leaf").evaluateAll((ls) => ls.map((l) => getComputedStyle(l).opacity));
  expect(leaves.every((o) => o === "0")).toBe(true);
});

test("every key that goes to an event is drawn alike, hovered or not, and names its words first", async ({ page }) => {
  await open(page, 40);
  const keys = page.locator("#event-table tbody button");
  await keys.nth(2).hover();
  const looks = await keys.evaluateAll((bs) => bs.filter((b) => !b.matches(":hover")).map((b) => `${getComputedStyle(b).color} ${getComputedStyle(b).borderColor}`));
  expect(new Set(looks).size).toBe(1);
  for (const b of await keys.all()) {
    const text = await b.locator(".board-flap").getAttribute("data-text");
    expect(await b.getAttribute("aria-label")).toMatch(new RegExp(`^${(text ?? "?").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}: go to event \\d+`));
  }
  await expect(page.locator("#event-table caption")).toContainText("A time or an outcome goes to its event.");
});
