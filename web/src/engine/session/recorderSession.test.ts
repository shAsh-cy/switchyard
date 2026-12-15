import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { STORIES, storyUrl, type StoryId, type StoryInfo } from "../../fixtures/catalog.ts";
import type { FrameScheduler } from "../playback/controller.ts";
import { stepAt } from "../narration/position.ts";
import { FixtureSimEngine } from "../sim/fixtureEngine.ts";
import { RecorderSession, type LoadedRun } from "./recorderSession.ts";
import { Store } from "./store.ts";

const source = {
  async load(story: StoryInfo) {
    return new Uint8Array(await readFile(fileURLToPath(storyUrl(story)))).buffer;
  },
};
function story(id: StoryId): StoryInfo {
  const s = STORIES.find((x) => x.id === id);
  if (s === undefined) throw new Error(id);
  return s;
}
const noFrames: FrameScheduler = { request: () => 1, cancel: () => undefined };

async function open(id: StoryId) {
  const announcer = new Store("");
  const s = new RecorderSession(new FixtureSimEngine({ source }), noFrames, announcer);
  const st = story(id);
  await s.load(st, { txn: st.focusTxn });
  const run = s.run;
  if (run === null) throw new Error("not loaded");
  return { s, run, announcer, st };
}

const lanesOf = (run: LoadedRun, txn: bigint | null, all: boolean) => (all ? run.model.lanesWithOthers(txn) : run.model.lanesFor(txn));

describe("RecorderSession's composition", () => {
  it("builds the run's payment models and boards with it, and places the selected payment's lanes", async () => {
    const { s, run, st } = await open("clean");
    expect(s.request).toBe(run.request);
    expect(run.models.of(st.focusTxn)).not.toBeNull();
    expect(run.boards.of(st.focusTxn)).not.toBeNull();
    expect(s.lanes.get()).toEqual(lanesOf(run, st.focusTxn, false));
    expect(s.allTraffic.get()).toBe(false);
  });

  it("draws every payment's lanes with all traffic on, and the selected payment's alone with it off", async () => {
    const { s, run, st } = await open("bug");
    s.setAllTraffic(true);
    expect(s.allTraffic.get()).toBe(true);
    expect(s.lanes.get()).toEqual(lanesOf(run, st.focusTxn, true));
    run.controller.selectTxn(1n);
    expect(s.lanes.get()).toEqual(lanesOf(run, 1n, true));
    s.setAllTraffic(false);
    expect(s.lanes.get()).toEqual(lanesOf(run, 1n, false));
  });

  it("says the story step at a paused playhead, and nothing while it plays", async () => {
    const { s, run, announcer, st } = await open("clean");
    const payment = run.models.of(st.focusTxn);
    if (payment === null) throw new Error("no payment");
    const seq = payment.steps[3] ?? 0;
    run.controller.seek(seq);
    expect(announcer.get()).toBe(payment.captions[stepAt(payment.steps, seq).index]?.text);
    announcer.set("");
    run.controller.play();
    expect(s.cursor.get().playing).toBe(true);
    expect(announcer.get()).toBe("");
  });

  it("puts the freeze-frame up on the violation, says so, and takes it down when playback resumes", async () => {
    const { s, run, announcer } = await open("bug");
    const v = run.index.violations[0] ?? 0;
    run.controller.seek(v);
    const frozen = s.frozen.get();
    expect(frozen).toMatchObject({ seq: v, txn: run.decoder.txn(v) });
    expect(frozen?.steps.length).toBeGreaterThan(0);
    expect(frozen?.numbers.size).toBe(frozen?.steps.length);
    expect(frozen?.range?.to).toBeLessThanOrEqual(v);
    expect(frozen?.ledger.imbalance).toMatch(/money not conserved$/);
    expect(announcer.get()).toMatch(new RegExp(`^Violation at event ${String(v)}\\. `));
    run.controller.seek(1);
    run.controller.play();
    expect(s.frozen.get()).toBeNull();
  });

  it("reads an event's ledger once per payment, and again for another payment", async () => {
    const { s, st } = await open("bug");
    const a = s.inspection(40, st.focusTxn);
    expect(s.inspection(40, st.focusTxn)).toBe(a);
    for (const seq of [41, 42, 43, 44]) s.inspection(seq, st.focusTxn);
    expect(s.inspection(40, st.focusTxn)).not.toBe(a);
    expect(s.inspection(40, st.focusTxn)).toEqual(a);
    const other = s.inspection(40, 1n);
    expect(other).not.toBe(s.inspection(40, st.focusTxn));
    expect(other.rows).toEqual(a.rows);
  });
});
