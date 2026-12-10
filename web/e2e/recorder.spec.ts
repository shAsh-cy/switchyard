import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { EventKind, TraceHeaderSize, TraceRecordOffset, TraceRecordSize } from "../src/gen/constants.ts";
import { expectBadgesClear, expectKnownCanvas, parkPointer } from "./screens.ts";

const SHOTS = "test-results/screenshots";
const sizes = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "mobile", width: 390, height: 844 },
] as const;

const root = fileURLToPath(new URL("../..", import.meta.url));
const fixtures = new URL("../src/fixtures/", import.meta.url);

interface Story {
  readonly id: string;
  readonly file: string;
  readonly seed: string;
  readonly profile: string;
  readonly mutations: readonly string[];
  readonly focusTxn: string;
  readonly workload: { readonly payments: number; readonly accounts: number; readonly banks: number; readonly faultPhaseMs: number };
  readonly events: number;
  readonly violation: { readonly invariantId: number } | null;
}

const manifest = JSON.parse(readFileSync(new URL("stories.json", fixtures), "utf8")) as { stories: Story[] };

function story(id: string): Story {
  const s = manifest.stories.find((x) => x.id === id);
  if (s === undefined) throw new Error(`story ${id} missing`);
  return s;
}

/** The first Violation record of a bundled trace: its sequence number and its cause. */
function violation(s: Story): { seq: number; cause: number } {
  const b = readFileSync(new URL(s.file, fixtures));
  for (let off = TraceHeaderSize; off < b.length; off += TraceRecordSize) {
    if (b[off + TraceRecordOffset.kind] === EventKind.EvViolation) {
      return { seq: (off - TraceHeaderSize) / TraceRecordSize + 1, cause: Number(b.readBigUInt64LE(off + TraceRecordOffset.cause)) };
    }
  }
  throw new Error(`${s.file} has no violation`);
}

function violationSeq(s: Story): number {
  return violation(s).seq;
}

/** The first record of a kind in a bundled trace, by sequence number. */
function firstSeq(s: Story, kind: number): number {
  const b = readFileSync(new URL(s.file, fixtures));
  for (let off = TraceHeaderSize; off < b.length; off += TraceRecordSize) {
    if (b[off + TraceRecordOffset.kind] === kind) return (off - TraceHeaderSize) / TraceRecordSize + 1;
  }
  throw new Error(`${s.file} has no record of kind ${String(kind)}`);
}

/** What the native Go CLI reports for a seed, to compare with the browser. */
function nativeRun(seed: number, profile: string): { events: number; stateHash: string } {
  const r = spawnSync("go", ["run", "-tags", "mutation", "./cmd/switchyard-sim", "run", "--seed", String(seed), "--profile", profile, "--json"], {
    cwd: root,
    encoding: "utf8",
  });
  if (r.status !== 0 && r.status !== 1) throw new Error(`switchyard-sim failed: ${r.stderr}`);
  return JSON.parse(r.stdout) as { events: number; stateHash: string };
}

async function position(page: Page): Promise<string> {
  return (await page.getByTestId("position").textContent()) ?? "";
}

/** Milliseconds since navigation started, in the page's clock. */
function pageNow(page: Page): Promise<number> {
  return page.evaluate(() => performance.now());
}

/** Measurements of this run, written to e2e/report.json once every test has run. */
type Measurements = Record<string, { value: number; unit: string; min?: number; max?: number; runs?: number }>;

// Playwright starts a new worker after a failed test, which drops module
// state, so measurements are kept in a file per run (keyed by the runner's
// process id) until the report is written.
const pending = new URL(`../test-results/measurements-${process.ppid}.json`, import.meta.url);

function readPending(): Measurements {
  return existsSync(pending) ? (JSON.parse(readFileSync(pending, "utf8")) as Measurements) : {};
}

const round2 = (v: number): number => Math.round(v * 100) / 100;

function measure(name: string, value: number, unit: string): void {
  const m = readPending();
  m[name] = { value: round2(value), unit };
  mkdirSync(new URL(".", pending), { recursive: true });
  writeFileSync(pending, JSON.stringify(m));
}

/** Records the median of several runs, with their range. */
function measureRuns(name: string, values: readonly number[], unit: string): number {
  const sorted = [...values].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
  const m = readPending();
  m[name] = { value: round2(median), unit, min: round2(sorted[0] ?? Number.NaN), max: round2(sorted.at(-1) ?? Number.NaN), runs: sorted.length };
  mkdirSync(new URL(".", pending), { recursive: true });
  writeFileSync(pending, JSON.stringify(m));
  return median;
}

test.afterAll(({ browser }) => {
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" });
  const report = {
    measured_at: new Date().toISOString(),
    commit: head.status === 0 ? head.stdout.trim() : null,
    browser: `${browser.browserType().name()} ${browser.version()}`,
    ...readPending(),
  };
  writeFileSync(new URL("report.json", import.meta.url), `${JSON.stringify(report, null, 2)}\n`);
});

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  return errors;
}

// Cold page loads, each in a fresh browser context so no cache is warm. Other
// workloads may share the machine, so one load is a noisy sample: the budget
// applies to the median of the runs, and the report keeps their range.
const COLD_LOADS = 3;

test("plays the bundled story within about a second while the simulator loads", async ({ browser }) => {
  const frames: number[] = [];
  const readies: number[] = [];
  for (let i = 0; i < COLD_LOADS; i++) {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto("/");
    await page.waitForFunction(() => {
      const seq = document.querySelector("[data-testid='position']")?.getAttribute("data-seq") ?? "0";
      return seq !== "0";
    });
    const firstFrame = await pageNow(page);
    console.log(`time to first playing frame: ${firstFrame.toFixed(0)} ms after navigation start`);
    frames.push(firstFrame);
    await expect(page.getByTestId("engine-status")).toHaveAttribute("data-state", "ready", { timeout: 20_000 });
    const ready = await pageNow(page);
    console.log(`WebAssembly simulator ready: ${ready.toFixed(0)} ms after navigation start`);
    readies.push(ready);
    await expect(page.getByTestId("footer")).toHaveText("All money is fake. Not NPCI-compliant and not affiliated with NPCI.");
    await expect(page.getByTestId("first-run")).toBeVisible();
    await context.close();
  }
  const median = measureRuns("first_playing_frame", frames, "ms after navigation start, median of cold loads");
  measureRuns("wasm_ready", readies, "ms after navigation start, median of cold loads");
  expect(median).toBeLessThan(1500);
});

test("replays a seed in WebAssembly, hunts a mutation, copies the link, and reloads to the same frame", async ({ page }) => {
  const errors = collectErrors(page);
  const native = nativeRun(42, "lossy");
  await page.goto("/");
  await page.getByLabel("Seed", { exact: true }).fill("42");
  await page.getByLabel("Fault profile").selectOption("lossy");
  await page.getByLabel("Mutation").selectOption("none");
  await page.getByTestId("run").click();
  // Not a bundled run: only the Go simulator in WebAssembly can produce it.
  await expect(page.getByTestId("position")).toHaveAttribute("data-events", String(native.events), { timeout: 30_000 });
  await expect(page).toHaveURL(/seed=42&profile=lossy/);
  await expect(page.getByTestId("engine-status")).toHaveAttribute("data-state", "ready");

  const bug = story("bug");
  const mutation = bug.mutations[0] ?? "";
  const at = violationSeq(bug);
  await page.getByRole("link", { name: "Hunt" }).click();
  await page.getByLabel("Mutation").selectOption(mutation);
  await page.getByLabel("Fault profile").selectOption(bug.profile);
  await page.getByTestId("hunt").click();
  const card = page.getByTestId("violation-card");
  await expect(card).toContainText(`(I${bug.violation?.invariantId ?? 0})`, { timeout: 60_000 });
  await expect(page.getByTestId("live-region")).toContainText(`Violation at event ${at}`);
  await expect(page).toHaveURL(new RegExp(`seed=${bug.seed}&profile=${bug.profile}&mut=${mutation}&at=${at}`));

  await page.getByTestId("step-to-cause").click();
  const cause = violation(bug).cause;
  await expect(page.getByTestId("position")).toHaveAttribute("data-seq", String(cause));
  await expect(page.getByTestId("position")).toHaveAttribute("data-events", String(bug.events));
  await page.getByTestId("share").click();
  const link = await page.getByTestId("share-link").inputValue();
  const w = bug.workload;
  const workload = `payments=${w.payments}&accounts=${w.accounts}&banks=${w.banks}&faultPhaseMs=${w.faultPhaseMs}`;
  expect(link).toMatch(new RegExp(`\\?seed=${bug.seed}&profile=${bug.profile}&mut=${mutation}&at=${cause}&txn=${bug.focusTxn}&${workload}$`));
  const before = await position(page);
  await page.getByRole("tab", { name: "Event" }).click();
  const fields = await page.getByTestId("event-fields").textContent();

  await page.goto(link);
  await expect(page.getByTestId("position")).toHaveText(before);
  await page.getByRole("tab", { name: "Event" }).click();
  await expect(page.getByTestId("event-fields")).toHaveText(fields ?? "");
  await expect(page.getByTestId("event-fields")).toContainText("Posting");
  // Served under the strict CSP from vite.config.ts: nothing may be blocked.
  expect(errors).toEqual([]);
});

test("a link to a seed that only WebAssembly can run reloads to the same frame", async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto("/?seed=42&profile=lossy&at=500");
  await expect(page.getByTestId("position")).toHaveAttribute("data-seq", "500", { timeout: 30_000 });
  const before = await position(page);
  await page.getByRole("tab", { name: "Event" }).click();
  const fields = await page.getByTestId("event-fields").textContent();
  await page.reload();
  await expect(page.getByTestId("position")).toHaveText(before, { timeout: 30_000 });
  await page.getByRole("tab", { name: "Event" }).click();
  await expect(page.getByTestId("event-fields")).toHaveText(fields ?? "");
  expect(errors).toEqual([]);
});

test("measures hunt throughput in the browser", async ({ page }) => {
  await page.goto("/?view=hunt");
  await expect(page.getByTestId("engine-status")).toHaveAttribute("data-state", "ready", { timeout: 20_000 });
  // M09 needs a crash during a storage write, which the calm profile never
  // injects, so this hunt keeps searching until it is cancelled.
  await page.getByLabel("Mutation").selectOption("M09");
  await page.getByLabel("Fault profile").selectOption("calm");
  await page.getByTestId("hunt").click();
  const started = Date.now();
  await page.waitForTimeout(5000);
  const text = (await page.getByTestId("hunt-progress").innerText()).replace(/\s+/g, " ");
  const elapsed = (Date.now() - started) / 1000;
  await page.getByRole("button", { name: "Cancel" }).click();
  console.log(`hunt progress after about 5 s: ${text}`);
  const seeds = Number(/Seeds explored (\d+)/i.exec(text)?.[1] ?? "0");
  measure("hunt_throughput", seeds / elapsed, "seeds per second (M09, calm profile, 4 workers)");
  expect(seeds).toBeGreaterThan(0);
});

test("keyboard: space plays, arrows step, slash focuses the seed, ? opens the sheet", async ({ page }) => {
  const clean = story("clean");
  await page.goto(`/?seed=${clean.seed}&profile=${clean.profile}&at=10&txn=${clean.focusTxn}`);
  // The readout names the step and the event ("step 2 of 30, event 10"; design review 10, J4); its data carries the event.
  await expect(page.getByTestId("position")).toHaveAttribute("data-seq", "10");
  await expect(page.getByTestId("position")).toHaveAttribute("title", /^event 10 of /);
  await page.locator("body").press("ArrowRight");
  await expect(page.getByTestId("position")).toHaveAttribute("data-seq", "11");
  await page.locator("body").press("Shift+ArrowRight");
  await expect(page.getByTestId("position")).not.toHaveAttribute("data-seq", "11");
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
  await expect(page.getByTestId("play")).toHaveAccessibleName("Pause");
});

test("shows designed states for WASM failure, seeds it cannot run, and no sandbox server", async ({ page }) => {
  await page.goto("/?simulate=wasm-failure&seed=42&profile=lossy");
  await expect(page.getByTestId("engine-status")).toContainText("WASM failed to load");
  await expect(page.getByTestId("run-error")).toContainText("needs the WebAssembly simulator");
  await page.goto("/?simulate=wasm-failure");
  await expect(page.getByTestId("engine-status")).toContainText("WASM failed to load");
  await expect(page.getByTestId("position")).not.toHaveText("");
  await page.goto("/?view=sandbox");
  await expect(page.getByTestId("sandbox-unconfigured")).toContainText("make dev");
});

test("captures every view at desktop and mobile sizes", async ({ page }) => {
  const timeout = story("timeout");
  const bug = story("bug");
  const clean = story("clean");
  const bugUrl = `/?seed=${bug.seed}&profile=${bug.profile}&mut=${bug.mutations.join(",")}&at=${violationSeq(bug)}&txn=${bug.focusTxn}`;
  const views = [
    { name: "recorder", url: `/?seed=${timeout.seed}&profile=${timeout.profile}&at=${Math.floor(timeout.events * 0.78)}&txn=${timeout.focusTxn}` },
    { name: "freeze-frame", url: bugUrl },
    { name: "hunt", url: `/?view=hunt&mut=${bug.mutations.join(",")}` },
    { name: "bugs", url: "/?view=bugs" },
    { name: "sandbox", url: "/?view=sandbox" },
    { name: "how", url: "/?view=how" },
    { name: "wasm-failed", url: `/?simulate=wasm-failure&seed=${clean.seed}&profile=${clean.profile}&at=30&txn=${clean.focusTxn}` },
  ];
  for (const size of sizes) {
    await page.setViewportSize({ width: size.width, height: size.height });
    for (const v of views) {
      await page.goto(v.url);
      await page.waitForLoadState("networkidle");
      await parkPointer(page);
      if (v.name === "recorder" || v.name === "freeze-frame") await expectKnownCanvas(page, size.width, `${v.name}-${size.name}`);
      await page.screenshot({ path: `${SHOTS}/${v.name}-${size.name}.png`, fullPage: true });
    }
    await page.goto(`/?seed=${clean.seed}&profile=${clean.profile}&at=30&txn=${clean.focusTxn}`);
    await page.getByRole("button", { name: "Switch to light theme" }).click();
    await page.screenshot({ path: `${SHOTS}/recorder-light-${size.name}.png`, fullPage: true });
    await page.getByRole("button", { name: "Switch to dark theme" }).click();
  }
});

test("captures the recorder states at three widths in both themes", async ({ page }) => {
  test.setTimeout(180_000);
  const timeout = story("timeout");
  const bug = story("bug");
  const focusUrl = `/?seed=${timeout.seed}&profile=${timeout.profile}&at=${Math.floor(timeout.events * 0.47)}&txn=${timeout.focusTxn}`;
  const bugUrl = `/?seed=${bug.seed}&profile=${bug.profile}&mut=${bug.mutations.join(",")}&at=${violationSeq(bug)}&txn=${bug.focusTxn}`;
  // The bug story runs five payments, so drawing all traffic adds the other four behind the focused one.

  const trafficUrl = `/?seed=${bug.seed}&profile=${bug.profile}&mut=${bug.mutations.join(",")}&at=${Math.floor(violationSeq(bug) * 0.8)}&txn=${bug.focusTxn}`;
  const widths = [
    { width: 1440, height: 900 },
    { width: 1366, height: 768 },
    { width: 390, height: 844 },
  ];
  const shot = async (name: string, width: number, theme: string) => {
    await parkPointer(page);
    await page.waitForTimeout(400);
    await expectKnownCanvas(page, width, `recorder-${name}-${String(width)}-${theme}`);
    await page.screenshot({ path: `${SHOTS}/recorder-${name}-${width}-${theme}.png` });
  };
  for (const theme of ["dark", "light"]) {
    await page.addInitScript((t) => {
      localStorage.setItem("switchyard.theme", t);
      localStorage.setItem("switchyard.firstRun", "done");
    }, theme);
    for (const { width, height } of widths) {
      await page.setViewportSize({ width, height });

      await page.goto("/");
      await expect(page.getByTestId("caption")).not.toBeEmpty();
      await page.waitForTimeout(1200);
      await shot("default", width, theme);

      await page.goto(trafficUrl);
      await expect(page.getByTestId("caption")).not.toBeEmpty();
      await expect(page.getByTestId("traffic-only")).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByTestId("traffic-all")).toHaveAttribute("aria-pressed", "false");
      await shot("focus", width, theme);
      // Every part of the recorder fits the width, with no sideways scrolling.
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${width} ${theme}`).toBeLessThanOrEqual(0);

      await page.getByTestId("traffic-all").click();
      await expect(page.getByTestId("traffic-all")).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByTestId("traffic-only")).toHaveAttribute("aria-pressed", "false");
      await shot("all", width, theme);

      // The caption track: Next moves the playhead to the next step of the story.
      await page.goto(focusUrl);
      const before = await position(page);
      const caption = await page.getByTestId("caption").innerText();
      await page.getByTestId("caption-next").click();
      await expect(page.getByTestId("position")).not.toHaveText(before);
      await expect(page.getByTestId("caption")).not.toHaveText(caption);
      await page.getByTestId("caption-next").click();
      await shot("narration", width, theme);
      await page.getByTestId("caption-prev").click();
      await expect(page.getByTestId("caption")).not.toHaveText(caption);

      // The freeze-frame: numbered steps, each one moves the playhead to its event.
      await page.goto(bugUrl);
      const card = page.getByTestId("violation-card");
      await expect(card).toContainText(`(I${bug.violation?.invariantId ?? 0})`);
      // The card says money is not conserved, so the meter below the fold is not needed to read it (finding 7).
      await expect(card.getByTestId("violation-balance")).toContainText("INR created, money not conserved");
      // On a phone the violation is named first, above the steps and the timeline, before the card further down.
      if (width < 640) await expect(page.getByTestId("violation-banner")).toBeInViewport();
      await shot("freeze-frame", width, theme);
      // The badges as the browser drew them, at this canvas, in this theme (design review 11, K4).
      await expectBadgesClear(page, `freeze-frame ${String(width)} ${theme}`);

      const first = card.getByTestId("violation-step-1");
      const label = (await first.getAttribute("aria-label")) ?? "";
      const target = /event (\d+)/.exec(label)?.[1] ?? "";
      // By keyboard: on a phone the fixed bottom navigation can sit over the button after scrolling.
      await first.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("position")).toHaveAttribute("data-seq", target);
    }
  }
});

test("the freeze-frame shows its whole card and the conservation meter on a laptop screen", async ({ browser }) => {
  const bug = story("bug");
  const bugUrl = `/?seed=${bug.seed}&profile=${bug.profile}&mut=${bug.mutations.join(",")}&at=${violationSeq(bug)}&txn=${bug.focusTxn}`;
  // On a first visit the stories' introduction takes a line above the timeline, so the column beside it is shorter.
  for (const firstVisit of [true, false]) {
    for (const viewport of [
      { width: 1366, height: 768 },
      { width: 1440, height: 900 },
    ]) {
      const where = `${String(viewport.width)} px${firstVisit ? ", first visit" : ""}`;
      const context = await browser.newContext({ viewport });
      const page = await context.newPage();
      if (!firstVisit) await page.addInitScript(() => {
        localStorage.setItem("switchyard.firstRun", "done");
      });
      await page.goto(bugUrl);
      const card = page.getByTestId("violation-card");
      await expect(card, where).toContainText(`(I${bug.violation?.invariantId ?? 0})`);
      // G4: every step, the explanation, and the rule, with nothing cut behind a "More below" fade.
      await expect(card.getByTestId("more-below"), where).toBeHidden();
      await expect(card.getByText("Rule:"), where).toBeInViewport({ ratio: 1 });
      await expect(card.getByTestId("violation-steps").locator("li").last(), where).toBeInViewport({ ratio: 1 });
      await expect(card.getByTestId("step-to-cause"), where).toBeInViewport({ ratio: 1 });
      // G5: the Conservation heading and the meter are on screen in the frozen state, in the card's header.
      await expect(card.getByRole("heading", { name: "Conservation" }), where).toBeInViewport({ ratio: 1 });
      await expect(card.getByTestId("card-meter"), where).toBeInViewport({ ratio: 1 });
      await expect(card.getByTestId("card-meter"), where).toHaveAttribute("data-fill", "imbalance");
      // H8: under the card the inspector shows its ledger whole, meter and all, or gives way to a link to the
      // inspector below the timeline; never tabs with nothing under them, nor a meter cut at the box's foot.
      const link = page.getByTestId("inspector-below-link");
      if (await link.isVisible()) {
        await expect(page.getByRole("region", { name: "Inspector" }), where).toHaveCount(1);
        await link.click();
        await expect(page.locator("#inspector-below").getByRole("tablist"), where).toBeInViewport();
      } else {
        const panel = page.getByRole("region", { name: "Inspector" }).getByRole("tabpanel");
        await expect(panel.getByRole("heading", { name: "Conservation" }), where).toBeVisible();
        const meter = await panel.getByTestId("conservation-meter").boundingBox();
        const shown = await panel.boundingBox();
        expect(meter, where).not.toBeNull();
        expect((meter?.y ?? 0) + (meter?.height ?? 0), `${where}: the meter whole inside the panel`).toBeLessThanOrEqual((shown?.y ?? 0) + (shown?.height ?? 0) + 0.5);
      }
      await context.close();
    }
  }
});

test("the inspector shows the payer, the payee, and the other accounts' button, or fades where it is cut", async ({ page }) => {
  // Design review 11 (K6): capped beside the timeline, the ledger cut its payee row and the button under it, with
  // nothing to say there was more.
  const clean = story("clean");
  const timeout = story("timeout");
  const bug = story("bug");
  const urls = [
    `/?simulate=wasm-failure&seed=${clean.seed}&profile=${clean.profile}&at=30&txn=${clean.focusTxn}`,
    `/?seed=${clean.seed}&profile=${clean.profile}&at=30&txn=${clean.focusTxn}`,
    `/?seed=${timeout.seed}&profile=${timeout.profile}&at=${Math.floor(timeout.events * 0.78)}&txn=${timeout.focusTxn}`,
    `/?seed=${bug.seed}&profile=${bug.profile}&mut=${bug.mutations.join(",")}&at=${violationSeq(bug)}&txn=${bug.focusTxn}`,
  ];
  await page.addInitScript(() => {
    localStorage.setItem("switchyard.firstRun", "done");
  });
  for (const size of [{ width: 1440, height: 900 }, { width: 1366, height: 768 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(size);
    for (const url of urls) {
      await page.goto(url);
      await expect(page.getByTestId("payment-ledger").first()).toBeVisible({ timeout: 20_000 });
      const where = `${String(size.width)} px, ${url}`;
      // A folded inspector gives way to the one below the timeline after its first measure: measure once that settles.
      await expect(async () => {
        const found = await page.evaluate(() => {
          const out: { what: string; bottom: number; top: number; limit: number; start: number; more: boolean; covered: boolean }[] = [];
          for (const scroll of document.querySelectorAll("[data-testid='inspector-scroll']")) {
            const body = scroll.querySelector(".ui-scroll-fade-body");
            const ledger = scroll.querySelector("[data-testid='payment-ledger']");
            if (body === null || ledger === null) continue;
            const b = body.getBoundingClientRect();
            const cue = scroll.querySelector<HTMLElement>("[data-testid='more-below']");
            const more = cue !== null && !cue.hidden;
            const rows = [...ledger.querySelectorAll("tbody tr")];
            const items: [string, Element | undefined][] = [
              ["the payer's row", rows.find((r) => r.textContent.includes("payer"))],
              ["the payee's row", rows.find((r) => r.textContent.includes("payee"))],
              ["the other accounts' button", scroll.querySelector("[aria-controls='other-accounts']") ?? undefined],
            ];
            // A run whose other accounts hold nothing has no button; the bug story, with five payments, has one (checked below).
            if (items[2]?.[1] === undefined) items.pop();
            for (const [what, el] of items) {
              const r = el?.getBoundingClientRect();
              // The "More below" cue never covers a row or the button: it is a strip under the scrolling box, and
              // what is drawn at the item's middle is the item itself.
              const c = cue?.getBoundingClientRect();
              const hit = r === undefined ? null : document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
              const covered = (more && c !== undefined && r !== undefined && c.top < r.bottom - 0.5 && c.bottom > r.top + 0.5) || (hit !== null && el !== undefined && !el.contains(hit));
              out.push({ what, top: r?.top ?? Number.NaN, bottom: r?.bottom ?? Number.NaN, start: b.top, limit: b.bottom, more, covered });
            }
          }
          return out;
        });
        expect(found.length, where).toBeGreaterThan(0);
        if (url.includes("mut=")) expect(found.map((f) => f.what), where).toContain("the other accounts' button");
        for (const f of found) {
          expect(f.top, `${f.what} at ${where}`).toBeGreaterThanOrEqual(f.start - 0.5);
          expect(f.bottom, `${f.what} at ${where}`).toBeLessThanOrEqual(f.limit + 0.5);
          expect(f.covered, `${f.what} covered at ${where}`).toBe(false);
        }

      }).toPass({ timeout: 10_000 });
    }
  }
});

test("a phone's story strip shows the story that is playing", async ({ page }) => {
  // Finding 12: the strip scrolls sideways; the current story's button is scrolled into it, the page is not.
  await page.setViewportSize({ width: 390, height: 844 });
  for (const id of ["bug", "recovery", "clean"]) {
    const s = story(id);
    const mut = s.mutations.length > 0 ? `&mut=${s.mutations.join(",")}` : "";
    await page.goto(`/?seed=${s.seed}&profile=${s.profile}${mut}&txn=${s.focusTxn}`);
    await expect.poll(() => storyShown(page), id).toBe(true);
    expect(await page.evaluate(() => window.scrollY), id).toBe(0);
  }
  // Picking another story by its button keeps it in view too.
  await page.getByTestId("stories-more").click();
  const fourth = page.getByTestId("story-list").getByRole("button").nth(3);
  await fourth.click();
  await expect(fourth).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => storyShown(page)).toBe(true);
});

/** Whether the current story's button lies whole inside the visible part of the story strip (to a pixel). */
function storyShown(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const list = document.querySelector("[data-testid='story-list']");
    const button = list?.querySelector("button[aria-pressed='true']");
    if (list == null || button == null) return false;
    const a = list.getBoundingClientRect();
    const b = button.getBoundingClientRect();
    return b.left >= a.left - 1 && b.right <= a.right + 1 && b.right <= window.innerWidth;
  });
}

test("captures the recovery story's node-down band", async ({ page }) => {
  const recovery = story("recovery");
  // The playhead just after the crash, so the band and its name are in view.
  const url = `/?seed=${recovery.seed}&profile=${recovery.profile}&at=${firstSeq(recovery, EventKind.EvCrash) + 1}&txn=${recovery.focusTxn}`;
  for (const { width, height, theme } of [
    { width: 1366, height: 768, theme: "dark" },
    { width: 1440, height: 900, theme: "light" },
    { width: 390, height: 844, theme: "dark" },
    { width: 390, height: 844, theme: "light" },
  ]) {
    await page.addInitScript((t) => {
      localStorage.setItem("switchyard.theme", t);
      localStorage.setItem("switchyard.firstRun", "done");
    }, theme);
    await page.setViewportSize({ width, height });
    await page.goto(url);
    await expect(page.getByTestId("caption")).not.toBeEmpty();
    await parkPointer(page);
    await page.waitForTimeout(400);
    await expectKnownCanvas(page, width, `recorder-recovery-${String(width)}-${theme}`);
    await page.screenshot({ path: `${SHOTS}/recorder-recovery-${String(width)}-${theme}.png` });
  }
});

test("every view's page ends at its footer, at 1366 and 390 px", async ({ page }) => {
  const bug = story("bug");
  const timeout = story("timeout");
  const urls = [
    "/",
    `/?seed=${timeout.seed}&profile=${timeout.profile}&at=${Math.floor(timeout.events * 0.78)}&txn=${timeout.focusTxn}`,
    `/?seed=${bug.seed}&profile=${bug.profile}&mut=${bug.mutations.join(",")}&at=${violationSeq(bug)}&txn=${bug.focusTxn}`,
    "/?view=hunt",
    "/?view=bugs",
    "/?view=sandbox",
    "/?view=how",
  ];
  for (const size of [
    { width: 1366, height: 768 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(size);
    for (const url of urls) {
      await page.goto(url);
      await page.waitForLoadState("networkidle");
      await expect(page.getByTestId("footer")).toBeAttached();
      const r = await page.evaluate(() => {
        const footer = document.querySelector("footer");
        const shell = footer?.parentElement;
        if (footer === null || shell === null || shell === undefined) return null;
        // The app shell pads its bottom for the phone tab bar; nothing else may follow the footer.
        const pad = parseFloat(getComputedStyle(shell).paddingBottom);
        return { scroll: document.documentElement.scrollHeight, end: Math.ceil(footer.getBoundingClientRect().bottom + window.scrollY + pad) };
      });
      expect(r, url).not.toBeNull();
      expect(r?.scroll, `${url} at ${size.width} px`).toBeLessThanOrEqual(Math.max(size.height, r?.end ?? 0) + 1);
    }
  }
});

test("no horizontal overflow at 360 px", async ({ page }) => {
  const bug = story("bug");
  await page.setViewportSize({ width: 360, height: 780 });
  const bugUrl = `/?seed=${bug.seed}&profile=${bug.profile}&mut=${bug.mutations.join(",")}&at=${violationSeq(bug)}&txn=${bug.focusTxn}`;
  for (const url of [bugUrl, "/?view=hunt", "/?view=bugs", "/?view=sandbox", "/?view=how"]) {
    await page.goto(url);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, url).toBeLessThanOrEqual(0);
  }
});

for (const width of [360, 390]) {
  test(`navigation fits one line at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 780 });
    for (const url of ["/", "/?view=hunt", "/?view=how"]) {
      await page.goto(url);
      const nav = page.getByRole("navigation", { name: "Views" });
      const links = nav.getByRole("link");
      await expect(links).toHaveCount(5);
      const boxes = await links.evaluateAll((els) =>
        els.map((el) => {
          const r = el.getBoundingClientRect();
          return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, clipped: el.scrollWidth > el.clientWidth };
        }),
      );
      const first = boxes[0];
      if (first === undefined) throw new Error("no links");
      for (const b of boxes) {
        expect(b.top, url).toBe(first.top);
        expect(b.bottom, url).toBe(first.bottom);
        expect(b.left, url).toBeGreaterThanOrEqual(0);
        expect(b.right, url).toBeLessThanOrEqual(width);
        expect(b.clipped, url).toBe(false);
      }
      // Every label stays on one line.
      const lines = await links.evaluateAll((els) => els.map((el) => {
        const label = [...el.querySelectorAll("span")].find((s) => s.offsetParent !== null);
        if (label === undefined) return 0;
        return Math.round(label.getBoundingClientRect().height / parseFloat(getComputedStyle(label).lineHeight));
      }));
      expect(lines, url).toEqual([1, 1, 1, 1, 1]);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, url).toBeLessThanOrEqual(0);
      await expect(nav.getByRole("link", { name: "Hunt" })).toBeVisible();
    }
  });
}

test("timeline renders a 100,000-event trace at 60 fps while scrubbing", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.goto("/?bench=timeline");
  const result = page.locator("#bench-result");
  await expect(result).not.toHaveText("running", { timeout: 60_000 });
  const r = JSON.parse((await result.textContent()) ?? "{}") as { events: number; meanMs: number; p95Ms: number; scrubFps: number };
  console.log(`timeline benchmark: ${JSON.stringify(r)}`);
  measure("timeline_frame_mean", r.meanMs, `ms per frame, ${r.events} events, all traffic behind a payment`);
  measure("timeline_frame_p95", r.p95Ms, `ms per frame, ${r.events} events, all traffic behind a payment`);
  expect(r.events).toBeGreaterThanOrEqual(100_000);
  expect(r.p95Ms).toBeLessThan(16.7);
});
