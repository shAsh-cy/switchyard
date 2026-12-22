import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { BUDGET, withinBudget } from "./budgets.ts";
import { freezeFrameUrl, story, violationSeq } from "./stories.ts";

// The yard: what it costs to draw (ADR 0022, ADR 0025), where it sits on a
// screen, and the bug story it tells with the run that has no bug.

const SHOTS = "test-results/screenshots";
mkdirSync(SHOTS, { recursive: true });

interface Result {
  readonly renderer: string;
  readonly sceneFrames: number;
  readonly meanMs: number;
  readonly p95Ms: number;
  readonly fps: number;
}

/** One 60 fps frame. */
const FRAME_MS = 1000 / 60;

test("the yard draws every frame of the bug story, moving and scrubbing, within a 60 fps frame", BUDGET, async ({ page }) => {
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
  for (const name of ["canvas", "canvas-motion", "canvas-scrub"]) {
    withinBudget(rs.find((r) => r.renderer === name)?.p95Ms, FRAME_MS, `${name} p95 frame ms`);
  }
});

/** The page's top and bottom of a test id's first element, in viewport pixels, and the page's scroll. */
async function boxes(page: Page, ids: readonly string[]): Promise<{ scrollY: number; height: number; at: Record<string, { top: number; bottom: number } | null> }> {
  return page.evaluate((list) => {
    const at: Record<string, { top: number; bottom: number } | null> = {};
    for (const id of list) {
      const r = document.querySelector(`[data-testid='${id}']`)?.getBoundingClientRect();
      at[id] = r === undefined ? null : { top: r.top + window.scrollY, bottom: r.bottom + window.scrollY };
    }
    return { scrollY: window.scrollY, height: window.innerHeight, at };
  }, ids);
}

for (const size of [{ width: 1366, height: 768 }, { width: 1440, height: 900 }]) {
  for (const visit of ["first", "later"] as const) {
    test(`at ${String(size.width)} x ${String(size.height)} the yard, its caption, and the transport fit without scrolling, ${visit} visit`, async ({ page }) => {
      if (visit === "later") await page.addInitScript(() => { localStorage.setItem("switchyard.firstRun", "done"); });
      await page.setViewportSize(size);
      await page.goto("/");
      await expect(page.getByTestId("caption")).not.toBeEmpty({ timeout: 20_000 });
      const b = await boxes(page, ["yard", "caption-bar", "play", "position"]);
      expect(b.scrollY).toBe(0);
      for (const id of ["yard", "caption-bar", "play", "position"]) {
        const r = b.at[id];
        expect(r, id).not.toBeNull();
        expect(r?.top ?? -1, id).toBeGreaterThanOrEqual(0);
        expect(r?.bottom ?? Infinity, id).toBeLessThanOrEqual(b.height);
      }
      await page.screenshot({ path: `${SHOTS}/yard-fold-${String(size.width)}-${visit}.png` });
    });
  }
}

test("a phone draws the compact yard with the step list directly under it", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(page.getByTestId("caption")).not.toBeEmpty({ timeout: 20_000 });
  const b = await boxes(page, ["story-list", "yard", "story-steps", "caption-bar", "play"]);
  const at = (id: string) => {
    const r = b.at[id];
    if (r == null) throw new Error(`${id} missing`);
    return r;
  };
  // Story strip, yard, steps, then the caption row and the transport: each below the one before.
  const order = ["story-list", "yard", "story-steps", "caption-bar", "play"];
  for (const [i, id] of order.slice(1).entries()) expect(at(id).top, `${id} under ${order[i] ?? ""}`).toBeGreaterThanOrEqual(at(order[i] ?? "").bottom);
  // Nothing between the yard and the steps but the gap between them.
  expect(at("story-steps").top - at("yard").bottom).toBeLessThanOrEqual(16);
  // The compact yard is shorter than the screen, not 820 px.
  expect(at("yard").bottom - at("yard").top).toBeLessThan(700);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  // A first visit's first screen, unscrolled: every station of the yard, the banks included, and the start of the
  // step list sit above the bottom tab bar; the evidence board and the first visit's note follow the yard's card.
  const first = await page.evaluate(() => {
    const bar = document.querySelector("nav[aria-label='Views']")?.getBoundingClientRect().top ?? 0;
    const bottoms = [...document.querySelectorAll("[data-testid^='yard-station-']")].map((e) => e.getBoundingClientRect().bottom);
    const step = document.querySelector("[data-testid='narration-step-1']")?.getBoundingClientRect().top ?? Infinity;
    return { scrollY: window.scrollY, bar, bottoms, step };
  });
  expect(first.scrollY).toBe(0);
  expect(first.bottoms).toHaveLength(5);
  for (const b of first.bottoms) expect(b, "a station under the tab bar").toBeLessThanOrEqual(first.bar);
  expect(first.step, "the first step under the tab bar").toBeLessThan(first.bar);
  expect(at("yard").top).toBeLessThan((await boxes(page, ["evidence"])).at.evidence?.top ?? 0);
  await expect(page.getByTestId("first-run")).toBeAttached();
  await page.screenshot({ path: `${SHOTS}/yard-phone-390.png`, fullPage: true });
});

for (const size of [{ width: 390, height: 844 }, { width: 412, height: 823 }]) {
  test(`at ${String(size.width)} x ${String(size.height)} the first frame holds the yard and its first steps, unshifted`, async ({ page }) => {
    // The page carries the first story's trace, so its run is in the first frame (ADR 0030): the largest text on a
    // phone's first screen, the first step, paints with the first contentful paint, not a fetch later, and the yard
    // has its height in that frame, so nothing under it moves. 412 x 823 is Lighthouse's mobile screen.
    await page.setViewportSize(size);
    await page.addInitScript(() => {
      const w = window as unknown as { lcp: { t: number; inSteps: boolean }[]; shift: number };
      w.lcp = [];
      w.shift = 0;
      new PerformanceObserver((list) => {
        for (const e of list.getEntries() as (PerformanceEntry & { element: Element | null })[]) {
          w.lcp.push({ t: e.startTime, inSteps: e.element?.closest("[data-testid='narration']") != null });
        }
      }).observe({ type: "largest-contentful-paint", buffered: true });
      new PerformanceObserver((list) => {
        for (const e of list.getEntries() as (PerformanceEntry & { value: number; hadRecentInput: boolean })[]) if (!e.hadRecentInput) w.shift += e.value;
      }).observe({ type: "layout-shift", buffered: true });
    });
    await page.goto("/");
    await expect(page.getByTestId("narration-step-1")).toBeVisible({ timeout: 20_000 });
    // Two frames more, so every paint of the first ones has been reported.
    await page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => { requestAnimationFrame(done); }); }));
    const r = await page.evaluate(() => {
      const w = window as unknown as { lcp: { t: number; inSteps: boolean }[]; shift: number };
      return { lcp: w.lcp, shift: w.shift, fcp: performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? -1 };
    });
    const last = r.lcp.at(-1);
    expect(last?.inSteps, "the largest text is a step").toBe(true);
    expect(last?.t, "it paints in the first frame").toBe(r.fcp);
    expect(r.shift).toBeLessThan(0.01);
  });
}

test("a phone at the bug's alarm shows the story strip, the whole yard, and the start of the steps first", async ({ page }) => {
  const bug = story("bug");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(freezeFrameUrl(bug));
  await expect(page.getByTestId("violation-card")).toBeAttached({ timeout: 20_000 });
  const b = await boxes(page, ["story-list", "yard", "story-steps", "violation-banner"]);
  const bar = await page.evaluate(() => document.querySelector("nav[aria-label='Views']")?.getBoundingClientRect().top ?? 0);
  const at = (id: string) => {
    const r = b.at[id];
    if (r == null) throw new Error(`${id} missing`);
    return r;
  };
  expect(b.scrollY).toBe(0);
  expect(at("story-list").top).toBeGreaterThanOrEqual(0);
  expect(at("yard").bottom, "the yard above the tab bar").toBeLessThanOrEqual(bar);
  // The steps' heading and the start of their list.
  expect(at("story-steps").top + 40, "the start of the steps above the tab bar").toBeLessThanOrEqual(bar);
  // The yard's alarm names the invariant there; the banner with its link to the explanation follows the steps.
  await expect(page.getByTestId("yard-description")).toContainText(`Alarm: I${String(bug.violation?.invariantId ?? 0)}`);
  expect(at("violation-banner").top).toBeGreaterThanOrEqual(at("story-steps").bottom);
  await page.screenshot({ path: `${SHOTS}/yard-phone-alarm-390.png` });
});

test("a phone brings the yard back into view on the same run without the bug", async ({ page }) => {
  test.setTimeout(120_000);
  const bug = story("bug");
  await page.addInitScript(() => { localStorage.setItem("switchyard.firstRun", "done"); });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(freezeFrameUrl(bug));
  await expect(page.getByTestId("violation-card")).toBeAttached({ timeout: 20_000 });
  const toggle = page.getByTestId("story-steps").getByTestId("story-pair-switch");
  await toggle.scrollIntoViewIfNeeded();
  await toggle.click();
  await expect(page.getByTestId("violation-card")).toHaveCount(0, { timeout: 60_000 });
  await expect(page.getByTestId("yard-description")).toContainText("refused by a tombstone", { timeout: 60_000 });
  const yard = await page.getByTestId("yard").boundingBox();
  expect(yard?.y ?? -1, "the yard's top in view").toBeGreaterThanOrEqual(-1);
  expect((yard?.y ?? 0) + (yard?.height ?? 0) / 2, "the yard in view").toBeLessThanOrEqual(844);
  await page.screenshot({ path: `${SHOTS}/yard-phone-without-bug-390.png` });
});

for (const size of [{ width: 1366, height: 768 }, { width: 390, height: 844 }]) {
  test(`at ${String(size.width)} px the yard opens its key in the How it works legend's words`, async ({ page }) => {
    await page.setViewportSize(size);
    await page.goto("/");
    await expect(page.getByTestId("caption")).not.toBeEmpty({ timeout: 20_000 });
    const control = page.getByTestId("yard-key");
    await expect(control).toHaveText(size.width > 700 ? "What am I looking at?" : "Key");
    // On the yard, inside its drawing, and above the fold.
    const yard = await page.getByTestId("yard").boundingBox();
    const key = await control.boundingBox();
    expect(key !== null && yard !== null && key.x >= yard.x && key.x + key.width <= yard.x + yard.width + 0.5 && key.y >= yard.y && key.y + key.height <= yard.y + yard.height + 0.5).toBe(true);
    // Inside the corner the yard keeps free for it, clear of the route's states (geometry.test.ts).
    const corner = await control.locator("xpath=..").boundingBox();
    expect(corner !== null && key !== null && key.x >= corner.x - 0.5 && key.x + key.width <= corner.x + corner.width + 0.5).toBe(true);
    await control.click();
    // On a wide screen the key docks under the yard, which stays uncovered; on a phone it is a sheet.
    const docked = size.width >= 640;
    const sheet = docked ? page.getByRole("region", { name: "What am I looking at?" }) : page.getByRole("dialog", { name: "What am I looking at?" });
    await expect(sheet).toBeVisible();
    if (docked) {
      const panel = await sheet.boundingBox();
      const canvas = await page.getByTestId("yard").getByRole("img").boundingBox();
      expect(panel !== null && canvas !== null && panel.y >= canvas.y + canvas.height).toBe(true);
      await expect(control).toHaveAttribute("aria-expanded", "true");
    }
    const list = sheet.getByTestId("yard-key-list");
    for (const name of ["Station", "Car", "Buffer stop clamp", "Points", "Weighbridge", "Alarm"]) await expect(list.getByText(name, { exact: true })).toBeVisible();
    // Each entry the payment draws has a sample of it, cut from the yard on screen.
    for (const e of ["station", "car", "points"]) {
      const sample = list.getByTestId(`yard-key-sample-${e}`);
      await sample.scrollIntoViewIfNeeded();
      await expect(sample).toBeVisible();
      expect(await sample.evaluate((c: HTMLCanvasElement) => c.width > 0 && c.height > 0)).toBe(true);
    }
    await page.screenshot({ path: `${SHOTS}/yard-key-${String(size.width)}.png` });
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(control).toBeFocused();
  });
}

test("the yard's stations and cars are reachable and selectable from the keyboard", async ({ page }) => {
  const clean = story("clean");
  await page.addInitScript(() => { localStorage.setItem("switchyard.firstRun", "done"); });
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto(`/?seed=${clean.seed}&profile=${clean.profile}&at=20&txn=${clean.focusTxn}`);
  const spots = page.getByTestId("yard-spots");
  await expect(spots.getByRole("button", { name: /^Station bank2/ })).toBeVisible({ timeout: 20_000 });
  // Tab from the first station to the next: the focus is drawn on the yard.
  await spots.getByRole("button", { name: /^Station client/ }).focus();
  await page.keyboard.press("Tab");
  const psp = spots.getByRole("button", { name: /^Station psp/ });
  await expect(psp).toBeFocused();
  expect(await psp.evaluate((el) => el.matches(":focus-visible") && getComputedStyle(el).outlineStyle !== "none")).toBe(true);
  // In the lit track's colour, not the page's focus colour, which in the light theme is near the caution amber.
  const ring = await psp.evaluate((el) => {
    const probe = document.createElement("span");
    probe.style.color = "var(--yard-track-on)";
    el.append(probe);
    const want = getComputedStyle(probe).color;
    probe.remove();
    return { got: getComputedStyle(el).outlineColor, want };
  });
  expect(ring.got).toBe(ring.want);
  // A car, from the keyboard, selects its send as a click does: the playhead moves to it.
  const car = spots.getByRole("button", { name: /^Car / }).first();
  // Its name says what activating it does.
  await expect(car).toHaveAccessibleName(/Selects this message and moves the playhead to its send, event \d+\.$/);
  await car.focus();
  const before = await page.getByTestId("position").getAttribute("data-seq");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("position")).not.toHaveAttribute("data-seq", before ?? "");
  // A station selects its latest event at the playhead.
  await page.getByTestId("position").scrollIntoViewIfNeeded();
  await spots.getByRole("button", { name: /^Station bank1/ }).press("Enter");
  await expect(page.getByTestId("caption")).toContainText("bank1");
  await page.screenshot({ path: `${SHOTS}/yard-keyboard-1366.png` });
});

test("a phone keeps the page still while the story plays, scrolling only its step list", async ({ page }) => {
  test.setTimeout(60_000);
  await page.addInitScript(() => { localStorage.setItem("switchyard.firstRun", "done"); });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(page.getByTestId("caption")).not.toBeEmpty({ timeout: 20_000 });
  // Paused on an early step, then played from the transport, which the reader has scrolled to.
  const play = page.getByTestId("play");
  if ((await play.getAttribute("aria-label")) === "Pause") await play.click();
  await page.getByTestId("caption-next").click();
  await play.scrollIntoViewIfNeeded();
  const before = await page.evaluate(() => window.scrollY);
  await play.click();
  const box = page.getByTestId("story-steps-box").locator(".ui-scroll-fade-body");
  const samples: { scrollY: number; inView: boolean; listTop: number }[] = [];
  for (let i = 0; i < 12; i++) {
    await page.waitForTimeout(400);
    samples.push(
      await box.evaluate((el) => {
        const cur = el.querySelector("[aria-current='step']")?.getBoundingClientRect();
        const b = el.getBoundingClientRect();
        return { scrollY: window.scrollY, inView: cur !== undefined && cur.top >= b.top - 1 && cur.bottom <= b.bottom + 1, listTop: el.scrollTop };
      }),
    );
  }
  // The page never moved; the list scrolled itself to keep the current step in view.
  expect(samples.map((s) => s.scrollY)).toEqual(samples.map(() => before));
  expect(samples.every((s) => s.inView), JSON.stringify(samples)).toBe(true);
  expect(Math.max(...samples.map((s) => s.listTop))).toBeGreaterThan(0);
});

test("watching a bug get caught plays the bug story in under 20 s, a caption for every step", BUDGET, async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/");
  await expect(page.getByTestId("caption")).not.toBeEmpty({ timeout: 20_000 });
  // Every story step's counter, as the caption bar shows it while the story plays.
  await page.evaluate(() => {
    const seen = new Set<string>();
    (window as unknown as { seenSteps: Set<string> }).seenSteps = seen;
    new MutationObserver(() => {
      const t = document.querySelector("[data-testid='caption-counter']")?.textContent;
      if (t != null) seen.add(t);
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  // Only the bug story's steps count: the set empties as the button is pressed.
  await page.getByTestId("watch-bug").evaluate((b) => {
    b.addEventListener("click", () => { (window as unknown as { seenSteps: Set<string> }).seenSteps.clear(); }, { capture: true });
  });
  const start = Date.now();
  await page.getByTestId("watch-bug").click();
  await expect(page.getByTestId("violation-card")).toBeVisible({ timeout: 30_000 });
  const elapsed = Date.now() - start;
  console.log(`bug story played in ${String(elapsed)} ms`);
  withinBudget(elapsed, 20_000, "bug story ms");
  const seen = await page.evaluate(() => [...(window as unknown as { seenSteps: Set<string> }).seenSteps]);
  const last = await page.getByTestId("caption-counter").textContent();
  const total = Number(/of (\d+)/.exec(last ?? "")?.[1] ?? Number.NaN);
  expect(total).toBeGreaterThan(10);
  for (let n = 1; n <= total; n++) expect(seen, `step ${String(n)}`).toContain(`step ${String(n)} of ${String(total)}`);
  await page.screenshot({ path: `${SHOTS}/yard-bug-caught-1366.png` });
});

test("the same run without the bug refuses the late Credit with a tombstone", async ({ page }) => {
  test.setTimeout(120_000);
  const bug = story("bug");
  await page.addInitScript(() => { localStorage.setItem("switchyard.firstRun", "done"); });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(freezeFrameUrl(bug));
  await expect(page.getByTestId("violation-card")).toBeVisible({ timeout: 20_000 });
  await page.getByTestId("without-bug").click();
  // The simulator runs the story's seed, faults, and workload with no mutation; the link says so.
  await expect(page.getByTestId("violation-card")).toHaveCount(0, { timeout: 60_000 });
  // It opens paused where the bug's run broke: the delivery of the same late Credit, refused here by a tombstone.
  await expect(page.getByTestId("play")).toHaveAccessibleName("Play", { timeout: 60_000 });
  await expect(page.getByTestId("position")).not.toHaveAttribute("data-seq", "0");
  await expect(page.getByTestId("yard-description")).toContainText(/Credit[^;]*arrived at bank\d[^;]*refused by a tombstone/);
  // Above the inspector it says what the run is and offers the way back, as a phone's step list does.
  await expect(page.getByTestId("inspector-pair")).toContainText("no bug injected");
  await expect(page.getByTestId("inspector-pair").getByTestId("story-pair-switch")).toHaveText("Back to the bug");
  await page.screenshot({ path: `${SHOTS}/yard-without-bug-opened-1440.png` });
  await page.getByTestId("all-steps").click({ timeout: 60_000 });
  await expect(page.getByTestId("story-steps").getByTestId("story-pair")).toContainText("no bug injected");
  const url = new URL(page.url());
  expect(url.searchParams.get("seed")).toBe(bug.seed);
  expect(url.searchParams.get("mut")).toBeNull();
  expect(url.searchParams.get("payments")).toBe(String(bug.workload.payments));
  // Its steps: the bank records the cancel as a tombstone, then refuses the late Credit.
  const steps = page.getByTestId("story-steps");
  await expect(steps).toContainText("records CREDIT_CANCELLED");
  await expect(steps).toContainText("answers DECLINED, reason TOMBSTONED");
  // Stepped to the refusal, the yard shows the clamp locked and the Credit refused.
  await steps.getByRole("button", { name: /answers DECLINED, reason TOMBSTONED/ }).first().click();
  const description = page.getByTestId("yard-description");
  await expect(description).toContainText("buffer stop locked");
  await page.getByTestId("caption-prev").click();
  await expect(description).toContainText("refused by a tombstone");
  await page.screenshot({ path: `${SHOTS}/yard-without-bug-1440.png` });
  // No violation anywhere in the run: the whole-run overview marks none, and its end has no freeze-frame.
  await expect(page.getByRole("button", { name: /Jump to the violation/ })).toHaveCount(0);
  await page.getByRole("slider", { name: "Playhead" }).press("End");
  await expect(page.getByTestId("violation-card")).toHaveCount(0);
  // And back to the bug in one click.
  await page.getByTestId("inspector-pair").getByTestId("story-pair-switch").click();
  await expect(page).toHaveURL(new RegExp(`mut=${bug.mutations.join(",")}`));
});

test("Go to end on a run that stopped on a violation lands on its freeze-frame", async ({ page }) => {
  const bug = story("bug");
  await page.addInitScript(() => { localStorage.setItem("switchyard.firstRun", "done"); });
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto(freezeFrameUrl(bug));
  await expect(page.getByTestId("violation-card")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "Go to start" }).click();
  await expect(page.getByTestId("position")).toHaveAttribute("data-seq", "0");
  await page.getByTestId("go-to-end").click();
  // The violation, not the End record after it: the card is up again.
  await expect(page.getByTestId("position")).toHaveAttribute("data-seq", String(violationSeq(bug)));
  await expect(page.getByTestId("violation-card")).toBeVisible();
});

test("the light departure board tones its letter tiles toward the panel", async ({ page }) => {
  const clean = story("clean");
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto(`/?seed=${clean.seed}&profile=${clean.profile}&at=30&txn=${clean.focusTxn}`);
  const cell = page.locator(".flap-cell:not(.board-probe)").first();
  await expect(cell).toBeVisible({ timeout: 20_000 });
  const tiles = await cell.evaluate((el) => {
    const colour = (v: string) => {
      const probe = document.createElement("span");
      probe.style.color = `var(${v})`;
      document.body.append(probe);
      const c = getComputedStyle(probe).color;
      probe.remove();
      return c;
    };
    return { theme: document.documentElement.dataset.theme ?? "", image: getComputedStyle(el).backgroundImage, plate: colour("--yard-plate"), tile: colour("--board-tile") };
  });
  expect(tiles.theme).toBe("light");
  // Each character cell is drawn on --board-tile, not on white plate tiles, which were noise on the light panel.
  expect(tiles.image).toContain(tiles.tile);
  expect(tiles.image).not.toContain(tiles.plate);
});
