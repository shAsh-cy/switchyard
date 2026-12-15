import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { SHOTS, captureAll, collectErrors } from "./screens.ts";

interface Story {
  readonly id: string;
  readonly seed: string;
  readonly profile: string;
  readonly mutations: readonly string[];
  readonly violation: { readonly invariantId: number } | null;
}

interface Row {
  readonly id: string;
  readonly detected: number;
  readonly searches: number;
  readonly median_ms: number | null;
  readonly median_seeds: number | null;
  readonly expected: readonly string[];
}

const stories = (JSON.parse(readFileSync(new URL("../src/fixtures/stories.json", import.meta.url), "utf8")) as { stories: Story[] }).stories;
const table = JSON.parse(readFileSync(new URL("../src/gen/mutations.json", import.meta.url), "utf8")) as { measured: boolean; mutations: Row[] };

/** A bundled story that catches an injected bug: its mutation and profile find a violation quickly. */
const caught = stories.find((s) => s.violation !== null && s.mutations.length > 0);

async function ready(page: Page): Promise<void> {
  await expect(page.getByTestId("engine-status")).toHaveAttribute("data-state", "ready", { timeout: 20_000 });
}

test("hunt: idle, mid-search, and a found violation that opens in the recorder", async ({ page }) => {
  test.setTimeout(180_000);
  const errors = collectErrors(page);
  if (caught === undefined) throw new Error("no bundled story with a caught bug");
  const mutation = caught.mutations[0] ?? "";
  await page.goto(`/?view=hunt&mut=${mutation}`);
  await ready(page);
  const workers = await page.locator("[data-testid^='worker-']").count();
  expect(workers).toBeGreaterThanOrEqual(1);
  await captureAll(page, "hunt", "idle");

  // M01 is the mutation no search detects (see the bug gallery), so this hunt keeps going until cancelled.
  const endless = table.mutations.find((m) => m.detected === 0)?.id ?? "M09";
  await page.getByLabel("Mutation").selectOption(endless);
  await page.getByTestId("hunt").click();
  await expect(page.getByTestId("hunt-status")).toHaveText(`Searching for ${endless}`);
  await expect.poll(async () => Number(await page.getByTestId("sparkline").getAttribute("data-samples")), { timeout: 20_000 }).toBeGreaterThan(3);
  // Every worker reports its own progress.
  for (let i = 1; i <= workers; i++) {
    await expect.poll(async () => Number(await page.getByTestId(`worker-${String(i)}`).getAttribute("data-explored"))).toBeGreaterThan(0);
  }
  await captureAll(page, "hunt", "searching");
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByTestId("hunt-status")).toHaveText("Cancelled");

  // The detected mutation that needs the most seeds, so the found state shows a search.
  const slow = [...table.mutations].filter((m) => m.detected > 0).sort((a, b) => (b.median_seeds ?? 0) - (a.median_seeds ?? 0))[0]?.id ?? mutation;
  await page.getByLabel("Mutation").selectOption(slow);
  await page.getByLabel("Fault profile").selectOption("swarm");
  await page.getByTestId("hunt").click();
  await expect(page.getByTestId("hunt-found")).toBeVisible({ timeout: 60_000 });
  await page.getByTestId("hunt-stay").click();
  const found = page.getByTestId("hunt-found");
  await expect(found).toContainText(/I\d+ [a-z]/);
  await expect(page.getByTestId("hunt-status")).toContainText("Stopped at seed");
  await expect(page.locator("[data-testid^='worker-'] [data-tone='violation']").first()).toBeVisible();
  await page.waitForTimeout(3000);
  await expect(page).toHaveURL(/view=hunt/);
  await captureAll(page, "hunt", "found");
  await page.getByTestId("hunt-open").click();
  await expect(page).toHaveURL(new RegExp(`profile=swarm&mut=${slow}`));
  await expect(page.getByTestId("violation-card")).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  expect(errors).toEqual([]);
});

test("hunt: a found violation hands off to the recorder on its own", async ({ page }) => {
  if (caught === undefined) throw new Error("no bundled story with a caught bug");
  const mutation = caught.mutations[0] ?? "";
  await page.goto(`/?view=hunt&mut=${mutation}`);
  await ready(page);
  await page.getByLabel("Fault profile").selectOption(caught.profile);
  await page.getByTestId("hunt").click();
  await expect(page.getByTestId("hunt-handoff")).toContainText("Opening in the recorder", { timeout: 60_000 });
  await expect(page).toHaveURL(/\?seed=\d+/, { timeout: 10_000 });
  await expect(page.getByTestId("violation-card")).toBeVisible({ timeout: 30_000 });
  // The recorder opens at the top of the page, with the header in view, wherever the Hunt page was scrolled.
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
});

test("bug gallery: filters, detection, undetected explanation, coloured diffs", async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto("/?view=bugs");
  const rows = page.locator("li[data-testid^='bug-']");
  await expect(rows).toHaveCount(table.mutations.length);
  await captureAll(page, "bugs", "list");

  // How to read the table is collapsed: no key chip shows until it is opened, by keyboard too.
  const guide = page.getByTestId("table-guide");
  await expect(guide.getByTestId("chip-key")).toBeHidden();
  await guide.getByTestId("table-guide-toggle").focus();
  await page.keyboard.press("Enter");
  await expect(guide.getByTestId("chip-key")).toBeVisible();
  await expect(guide.locator("[data-example='true']")).toHaveCount(5);
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); });
  await captureAll(page, "bugs", "guide");
  await guide.getByTestId("table-guide-toggle").click();
  await expect(guide.getByTestId("chip-key")).toBeHidden();

  // Never "0 ms".
  await expect(page.locator("main")).not.toContainText(/(^|[^\d.])0 ms/);
  const instant = table.mutations.find((m) => m.median_ms === 0);
  if (instant !== undefined) await expect(page.getByTestId(`time-${instant.id}`)).toHaveText("under 1 ms");

  // Every undetected mutation is marked and explained.
  const missed = table.mutations.filter((m) => table.measured && m.detected === 0);
  for (const m of missed) {
    await expect(page.getByTestId(`bug-${m.id}`)).toHaveAttribute("data-undetected", "true");
    await expect(page.getByTestId(`reason-${m.id}`)).not.toBeEmpty();
    // A recorded decision is linked from the explanation.
    const notes = (m as { notes?: string }).notes ?? "";
    for (const [, id] of notes.matchAll(/ADR (\d{4})/g)) {
      await expect(page.getByTestId(`reason-${m.id}`).locator(`a[data-adr="${id ?? ""}"]`)).toBeVisible();
    }
  }

  // Filter by actor, then by invariant.
  await page.getByTestId("actor-switch").click();
  const switchCount = await rows.count();
  expect(switchCount).toBeGreaterThan(0);
  expect(switchCount).toBeLessThan(table.mutations.length);
  await expect(page.getByTestId("gallery-count")).toHaveText(`Showing ${String(switchCount)} of ${String(table.mutations.length)}`);
  await captureAll(page, "bugs", "filtered");
  await page.getByRole("button", { name: "All", exact: true }).click();
  await page.getByLabel("Invariant").selectOption("I10");
  const withI10 = table.mutations.filter((m) => m.expected.includes("I10")).length;
  await expect(rows).toHaveCount(withI10);
  await page.getByLabel("Invariant").selectOption("");

  // The diff of the undetected mutation, and of one detected by another invariant than expected.
  const open = [missed[0]?.id ?? "M01", "M06"];
  for (const id of open) await page.getByTestId(`toggle-${id}`).click();
  // The equivalent mutation's row and its panel say the same thing.
  const m01 = page.getByTestId("expected-M01");
  if ((await m01.count()) > 0 && open.includes("M01")) {
    await expect(page.getByTestId("detail-equivalent-M01")).toHaveText((await m01.textContent()) ?? "");
  }
  const diff = page.getByTestId(`detail-${open[0] ?? ""}`).getByTestId("diff");
  await expect(diff.locator("[data-kind='del'], [data-kind='add']").first()).toBeVisible();
  await expect(diff.locator("[data-token]").first()).toBeVisible();
  // On a phone every diff line wraps inside the box: none runs past its right edge.
  await page.setViewportSize({ width: 390, height: 844 });
  for (const id of open) {
    const box = page.getByTestId(`detail-${id}`).getByTestId("diff");
    const cut = await box.evaluate((pre) => {
      const right = pre.getBoundingClientRect().right;
      return [...pre.querySelectorAll("[data-kind]")].filter((l) => l.getBoundingClientRect().right > right + 0.5 || l.scrollWidth > l.clientWidth + 0.5).map((l) => l.textContent);
    });
    expect(cut, id).toEqual([]);
    expect(await box.evaluate((pre) => pre.scrollWidth <= pre.clientWidth), id).toBe(true);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByTestId(`bug-${open[0] ?? ""}`).scrollIntoViewIfNeeded();
  await captureAll(page, "bugs", "diff");
  expect(errors).toEqual([]);
});

test("how it works: state machine, sequence, invariants; a transition plays its story", async ({ page }) => {
  // Two sets of captures, the page and its legend, at every size in both themes.
  test.setTimeout(120_000);
  const errors = collectErrors(page);
  await page.goto("/?view=how");
  // The document's title names the view, and follows the route.
  await expect(page).toHaveTitle("Guide, Switchyard");
  await expect(page.getByTestId("sm-coverage")).toContainText("transitions have a story", { timeout: 20_000 });
  await expect(page.getByTestId("sequence-diagram")).toBeVisible();
  const invariants = page.locator("[data-testid^='inv-I']:not([data-testid*='-M'])");
  expect(await invariants.count()).toBeGreaterThanOrEqual(10);
  await captureAll(page, "how", "default");

  // As drawn: no transition label overlaps another or crosses a line, at phone and desktop widths.
  for (const width of [360, 390, 1366, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const problems = await page.getByTestId("state-machine").evaluate((svg) => {
      interface Box { x1: number; y1: number; x2: number; y2: number }
      const labels = [...svg.querySelectorAll<SVGTextElement>("text[data-label]")].map((t) => {
        const b = t.getBBox();
        return { name: t.dataset.label ?? "", box: { x1: b.x, y1: b.y, x2: b.x + b.width, y2: b.y + b.height } };
      });
      // The visible line of each transition (the second; the first is a wide transparent hit area).
      const lines = [...svg.querySelectorAll("[data-transition]")].map((g) => {
        const l = g.querySelectorAll("line")[1];
        const n = (a: string) => Number(l?.getAttribute(a) ?? 0);
        return { x1: n("x1"), y1: n("y1"), x2: n("x2"), y2: n("y2") };
      });
      const overlap = (a: Box, b: Box) => a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2;
      const crosses = (s: Box, r: Box) => {
        for (let i = 0; i <= 200; i++) {
          const x = s.x1 + ((s.x2 - s.x1) * i) / 200;
          const y = s.y1 + ((s.y2 - s.y1) * i) / 200;
          if (x > r.x1 && x < r.x2 && y > r.y1 && y < r.y2) return true;
        }
        return false;
      };
      const out: string[] = [];
      labels.forEach((a, i) => {
        for (const b of labels.slice(i + 1)) if (overlap(a.box, b.box)) out.push(`${a.name} overlaps ${b.name}`);
        lines.forEach((s, j) => {
          if (crosses(s, a.box)) out.push(`${a.name} crosses line ${String(j + 1)}`);
        });
      });
      return out;
    });
    expect(problems, `at ${String(width)} px`).toEqual([]);
    // On a phone the sequence is a list that fits the width; wider, the drawing.
    if (width < 640) {
      const list = page.getByTestId("sequence-list");
      await expect(list).toBeVisible();
      await expect(page.getByTestId("sequence-diagram")).toBeHidden();
      expect(await list.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    } else {
      await expect(page.getByTestId("sequence-diagram")).toBeVisible();
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });

  // The yard's legend: the recorder's renderer draws a bundled story, and every part of it is a control that explains
  // it, by pointer and by keyboard.
  const legend = page.getByTestId("yard-legend");
  const title = page.getByTestId("legend-detail-title");
  await expect(legend.locator("[data-testid='spot-station-2']")).toBeAttached({ timeout: 20_000 });
  expect(await legend.locator("[data-testid^='spot-']").count()).toBeGreaterThan(10);
  await legend.locator("[data-testid^='spot-weighbridge-']").hover();
  await expect(title).toHaveText(/^Weighbridge: conservation/);
  await legend.locator("[data-testid='spot-station-2']").focus();
  await expect(title).toHaveText(/^Station: switch/);
  await page.keyboard.press("Tab");
  const next = await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "");
  expect(next).not.toBe("");
  await expect(title).toHaveText(next);
  // The glossary shows a part in the first story that draws it: the alarm, in the caught bug's.
  await legend.getByTestId("legend-find-alarm").click();
  await expect(title).toHaveText(/^Alarm: I\d+/);
  await expect(legend.locator("[data-testid^='spot-alarm-']")).toHaveAttribute("data-selected", "true");
  await captureAll(page, "how", "legend", () => legend.scrollIntoViewIfNeeded());
  // On a phone the yard is tall, its parts stay inside it, and the page does not scroll sideways.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(legend.locator("[data-testid='spot-station-2']")).toBeAttached();
  const outside = await page.getByTestId("legend-yard").evaluate((wrap) => {
    const r = wrap.getBoundingClientRect();
    return [...wrap.querySelectorAll("button")].filter((b) => {
      const s = b.getBoundingClientRect();
      const cx = s.left + s.width / 2;
      return cx < r.left || cx > r.right;
    }).length;
  });
  expect(outside).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  // Choosing a part on a phone shows its words in a sheet above the tab bar, and the part, still ringed, above the
  // sheet: tapped in the yard, or found from the glossary under it.
  const detail = page.getByTestId("legend-detail");
  const inSight = async () => {
    const chosen = legend.locator("[data-selected='true']");
    await expect(chosen).toHaveCount(1);
    await expect(chosen).toBeInViewport({ ratio: 1 });
    await expect(detail).toBeInViewport({ ratio: 0.9 });
    // Let a smooth scroll settle before measuring.
    await page.evaluate(() => new Promise((r) => setTimeout(r, 600)));
    const spot = await chosen.boundingBox();
    const words = await detail.boundingBox();
    const nav = await page.getByRole("navigation", { name: "Views" }).boundingBox();
    if (spot === null || words === null || nav === null) throw new Error("not laid out");
    expect(spot.y + spot.height, "the chosen part is above its words").toBeLessThanOrEqual(words.y);
    expect(words.y + words.height, "the words are above the tab bar").toBeLessThanOrEqual(nav.y + 1);
  };
  await legend.locator("[data-testid='spot-station-2']").click();
  await expect(title).toHaveText(/^Station: switch/);
  await inSight();
  await page.screenshot({ path: `${SHOTS}/how-legend-chosen-390-dark.png` });
  await legend.getByTestId("legend-find-buffer").click();
  await expect(title).toHaveText(/^Buffer stop at bank\d/);
  await inSight();
  // The page scrolled under the still mouse, and pointing does not change the part explained on a phone.
  await expect(title).toHaveText(/^Buffer stop at bank\d/);
  await page.screenshot({ path: `${SHOTS}/how-legend-found-390-dark.png` });
  await page.getByTestId("legend-detail-close").click();
  await expect(detail).toContainText("Nothing chosen yet");
  await expect(page.getByTestId("legend-detail-close")).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 900 });

  const link = page.getByTestId("state-machine").locator("a[data-transition]").first();
  await expect(link).toBeVisible();
  const href = (await link.getAttribute("href")) ?? "";
  expect(href).toMatch(/seed=\d+/);
  await link.click();
  await expect(page).not.toHaveURL(/view=how/);
  await expect(page).toHaveURL(/seed=\d+.*txn=\d+/);
  await expect(page).toHaveTitle("Recorder, Switchyard");
  await expect(page.getByTestId("position")).not.toHaveText("", { timeout: 20_000 });
  expect(errors).toEqual([]);
});

test("the unconfigured sandbox explains how to run the server", async ({ page }) => {
  await page.goto("/?view=sandbox");
  await expect(page.getByTestId("sandbox-not-hosted")).toContainText("The sandbox API is not hosted on this demo");
  await expect(page.getByTestId("sandbox-step-1")).toContainText("go run ./cmd/switchyard-server serve -dev");
  await expect(page.getByTestId("sandbox-step-2")).toContainText("VITE_API_URL=http://localhost:8080");
  await expect(page.getByTestId("example-response")).toContainText('"status": "COMPLETED"');
  // Each code block is reached by Tab and, on a phone, scrolls sideways inside its box, never the page.
  await page.setViewportSize({ width: 390, height: 844 });
  const blocks = page.getByTestId("sandbox-unconfigured").locator("pre");
  await expect(blocks).toHaveCount(4);
  await blocks.first().focus();
  for (let i = 1; i < 4; i++) {
    await page.keyboard.press("Tab");
    await expect(blocks.nth(i)).toBeFocused();
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); });
  await captureAll(page, "sandbox", "unconfigured");
});

test("the theme follows the system's colour scheme until the reader chooses one", async ({ page }) => {
  const html = page.locator("html");
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/?view=how");
  await expect(html).toHaveAttribute("data-theme", "light");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(html).toHaveAttribute("data-theme", "dark");
  // A choice is saved and wins over the system's scheme, after a reload too.
  await page.getByRole("button", { name: "Switch to light theme" }).click();
  await page.reload();
  await expect(html).toHaveAttribute("data-theme", "light");
});
