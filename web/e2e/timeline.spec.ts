import { expect, test } from "@playwright/test";
import { layoutProbe } from "./screens.ts";
import { story, violationSeq } from "./stories.ts";

const clean = story("clean");
const bug = story("bug");
const bugRun = `seed=${bug.seed}&profile=${bug.profile}&mut=${bug.mutations.join(",")}`;

/**
 * Views where the playhead lies outside the selected payment's events: the clean story's opening and its last step
 * (a stale deadline ignored a second after the payment's last event), the caught bug's opening, long before its
 * payment starts, and another payment of that run at the violation, seconds after that payment ended.
 */
const views = [
  { name: "the clean story's opening", seq: 0, url: `/?seed=${clean.seed}&profile=${clean.profile}&at=0&txn=${clean.focusTxn}` },
  { name: "the clean story's last step", seq: clean.events - 1, url: `/?seed=${clean.seed}&profile=${clean.profile}&at=${String(clean.events - 1)}&txn=${clean.focusTxn}` },
  { name: "the caught bug's opening", seq: 0, url: `/?${bugRun}&at=0&txn=${bug.focusTxn}` },
  { name: "txn 1 at the caught bug's violation", seq: violationSeq(bug), url: `/?${bugRun}&at=${String(violationSeq(bug))}&txn=1` },
];

const screens = [
  { width: 1366, height: 768 },
  { width: 390, height: 844 },
];

test("the train graph is fitted to the payment with the playhead in view", async ({ page }) => {
  // A link opens playing unless motion is reduced; paused, it stays on the event it names.
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const screen of screens) {
    await page.setViewportSize(screen);
    for (const v of views) {
      const where = `${v.name} at ${String(screen.width)} px`;
      await page.goto(v.url);
      await expect(page.getByTestId("position")).toHaveAttribute("data-seq", String(v.seq));
      const p = await layoutProbe(page);
      // The playhead's line is drawn on the canvas, not replaced by a note at its edge.
      const head = p.lines[0];
      expect(head, `${where}: the playhead's line`).toBeDefined();
      expect(head?.x ?? -1, where).toBeGreaterThanOrEqual(0);
      expect(head?.x ?? Infinity, where).toBeLessThanOrEqual(p.size.width);
      expect(p.labels.filter((l) => l.text.includes("playhead")).map((l) => l.text), where).toEqual([]);
    }
  }
});
