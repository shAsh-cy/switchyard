import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { STORIES, storyUrl, type StoryId, type StoryInfo } from "../../fixtures/catalog.ts";
import { EventKind, InvariantID, MsgKind } from "../../gen/constants.ts";
import type { FrameScheduler } from "../playback/controller.ts";
import { stepAt } from "../narration/position.ts";
import { FixtureSimEngine } from "../sim/fixtureEngine.ts";
import { RecorderSession, consequenceOf, deliveryIn, type LoadedRun } from "./recorderSession.ts";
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
    // The invariant that caught it is named as the detector; the imbalance is what it did to the run's money.
    expect(frozen?.detected).toBe(`Detected by the I3 atomicity checker at bank2, event ${String(v)}.`);
    expect(frozen?.consequence).toBe(`Its consequence across the whole run: ${frozen?.ledger.imbalance ?? ""}.`);
    expect(announcer.get()).toMatch(new RegExp(`^Violation at event ${String(v)}\\. `));
    run.controller.seek(1);
    run.controller.play();
    expect(s.frozen.get()).toBeNull();
    // Paused at any event after the violation, the verdict is up again, with its actions.
    run.controller.seek(v + 1);
    expect(s.frozen.get()?.seq).toBe(v);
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

  it("opens a run at its first violation, its end, or its story's first send of a kind", async () => {
    const { s, run, st } = await open("bug");
    const result = { request: st, trace: await source.load(st), focusTxn: st.focusTxn };
    s.show(result, { atFirstViolation: true });
    expect(s.cursor.get().seq).toBe(run.index.violations[0]);
    // The end of a run that broke an invariant is where the checker stopped it, so its verdict is up there.
    s.show(result, { atEnd: true });
    expect(s.cursor.get()).toMatchObject({ seq: run.index.violations[0], frozenOn: run.index.violations[0] });
    expect(s.frozen.get()?.seq).toBe(run.index.violations[0]);
    const clean = story("clean");
    s.show({ request: clean, trace: await source.load(clean), focusTxn: clean.focusTxn }, { atEnd: true });
    expect(s.cursor.get().seq).toBe(s.run?.decoder.length);
    // A later visit opens paused on the first step of the story, not before it.
    s.show(result, { atStoryStart: true });
    expect(s.cursor.get()).toMatchObject({ seq: s.run?.models.of(st.focusTxn)?.steps[0], playing: false });
    s.show(result, { atStoryStart: true, at: 9 });
    expect(s.cursor.get().seq).toBe(9);
    s.show(result, { atFirstSend: MsgKind.MsgCredit });
    const shown = s.run;
    const seq = s.cursor.get().seq;
    expect(shown?.decoder.kind(seq)).toBe(EventKind.EvSend);
    expect(shown?.decoder.msg(seq)).toBe(MsgKind.MsgCredit);
    expect(shown?.decoder.txn(seq)).toBe(st.focusTxn);
  });

  it("marks the car whose delivery broke the bug's run, and opens a run paused on that car's delivery", async () => {
    const { s, run, st } = await open("bug");
    const v = run.index.violations[0] ?? 0;
    const mark = s.violatingCar();
    const car = run.models.of(st.focusTxn)?.frameAt(v).violation?.car;
    expect(car).toBeDefined();
    expect(mark).toEqual({ txn: st.focusTxn, send: car?.send, msg: car?.msg, msgId: car?.msgId, duplicate: car?.duplicate });
    if (mark === null || car == null) throw new Error("no car");
    expect(deliveryIn(run.models, mark)).toBe(car.end);
    // Another run of the seed finds the same message by its id when its send moved.
    expect(deliveryIn(run.models, { ...mark, send: mark.send + 1 })).not.toBeNull();
    expect(deliveryIn(run.models, { ...mark, msgId: -1n })).toBeNull();
    const result = { request: st, trace: await source.load(st), focusTxn: st.focusTxn };
    s.show(result, { autoplay: true, atDeliveryOf: mark });
    expect(s.cursor.get()).toMatchObject({ seq: car.end, playing: false });
    // A run without the car opens where it would have.
    s.show(result, { atDeliveryOf: { ...mark, msgId: -1n }, atEnd: true });
    expect(s.cursor.get().seq).toBe(v);
  });

  it("calls an imbalance the violation itself only where conservation (I7) caught it", () => {
    expect(consequenceOf(InvariantID.InvI7, "+1.00 INR created, money not conserved")).toBe("+1.00 INR created, money not conserved.");
    expect(consequenceOf(InvariantID.InvI3, "+1.00 INR created, money not conserved")).toBe("Its consequence across the whole run: +1.00 INR created, money not conserved.");
    expect(consequenceOf(InvariantID.InvI3, null)).toBeNull();
  });

  it("marks no car in a run without a violation", async () => {
    const { s } = await open("clean");
    expect(s.violatingCar()).toBeNull();
  });

  it("reports a trace it cannot read as an error, and keeps no run", async () => {
    const { s, st } = await open("clean");
    s.show({ request: st, trace: new ArrayBuffer(8), focusTxn: null });
    const status = s.status.get();
    expect(status.kind).toBe("error");
    if (status.kind === "error") expect(status.message).toMatch(/^The trace is not valid: /);
    expect(s.run).toBeNull();
  });

  it("replays from the start, steps back to a cause, and stops following the run when disposed", async () => {
    const { s, run } = await open("bug");
    run.controller.seek(60);
    s.setFocus(60);
    s.showChain(true);
    s.replay();
    expect(s.focus.get()).toBeNull();
    expect(s.chain.get()).toBe(false);
    expect(s.cursor.get().playing).toBe(true);
    run.controller.pause();
    s.select(60);
    s.stepToCause();
    expect(s.cursor.get().seq).toBe(run.decoder.causeSeq(60));
    expect(s.chain.get()).toBe(true);
    s.setFocus(null);
    expect(s.chain.get()).toBe(false);
    const before = s.cursor.get();
    s.dispose();
    run.controller.seek(5);
    expect(s.cursor.get()).toBe(before);
  });
});
