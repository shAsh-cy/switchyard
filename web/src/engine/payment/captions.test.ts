import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { STORIES, storyUrl, type StoryInfo } from "../../fixtures/catalog.ts";
import { isNotification } from "../model/describe.ts";
import { EventKind, MsgKind } from "../../gen/constants.ts";
import { SYNTHETIC_PARAMS, cleanStory, m05Story, timeoutStory } from "../fixtures/stories.ts";
import { CheckpointIndex } from "../state/checkpoints.ts";
import { TraceIndex } from "../state/traceIndex.ts";
import { TimelineModel } from "../timeline/model.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import { explainViolation } from "../model/explain.ts";
import { freezeSteps } from "../narration/steps.ts";
import { DECIDED, REFUSED, storyCaptions, type Caption } from "./captions.ts";
import { environmentOf } from "./facts.ts";
import { SendTrips } from "./trips.ts";
import { PaymentModels } from "./models.ts";

function load(buf: ArrayBuffer) {
  const d = new BinaryTraceDecoder(buf);
  const index = new TraceIndex(d);
  const models = new PaymentModels({ decoder: d, index, model: new TimelineModel(d), checkpoints: new CheckpointIndex(d) });
  return { d, index, models, captions: (txn: bigint): readonly Caption[] => models.of(txn)?.captions ?? [] };
}

const texts = (buf: ArrayBuffer, txn = 1n) => load(buf).captions(txn).map((c) => c.text);

describe("story captions", () => {
  it("tells a clean payment in event order, from Pay to COMPLETED", () => {
    const t = texts(cleanStory(SYNTHETIC_PARAMS.clean));
    expect(t[0]).toBe("The PSP records the payment as PSP_SUBMITTED.");
    expect(t).toContain("The PSP sends Pay for 500.00 INR to the switch.");
    expect(t).toContain("The switch asks bank1 to reserve 500.00 INR (DebitReserve).");
    expect(t).toContain("bank1 posts the reserve: 500.00 INR from the payer (bank1/16) to holds.");
    expect(t).toContain("bank1 answers RESERVED (ReserveReply).");
    expect(t).toContain("The switch asks bank2 to credit 500.00 INR to the payee (Credit).");
    expect(t).toContain("bank2 posts the credit: 500.00 INR from settlement receivable to the payee (bank2/17).");
    expect(t).toContain("The switch moves the payment to COMPLETED.");
    expect(t.indexOf("The switch moves the payment to DEBIT_RESERVED.")).toBeLessThan(t.indexOf("The switch moves the payment to COMPLETED."));
    // Ordinary deliveries are drawn, not narrated.
    expect(t.some((s) => s.includes("reaches"))).toBe(false);
  });

  it("says why the switch reports COMPLETED at CREDIT_POSTED, before the debit's commit (ADR 0024)", () => {
    const clean = STORIES.find((s) => s.id === "clean");
    if (clean === undefined) throw new Error("no clean story");
    const t = texts(new Uint8Array(readFileSync(fileURLToPath(storyUrl(clean)))).buffer, clean.focusTxn);
    const posted = t.findIndex((s) => s.startsWith("The switch moves the payment to CREDIT_POSTED."));
    expect(t[posted]).toBe(`The switch moves the payment to CREDIT_POSTED.${DECIDED}`);
    // The switch's report of COMPLETED before its own COMPLETED says the same, and the commit comes after it.
    const report = t.findIndex((s) => s.startsWith("The switch") && s.includes("the payment is COMPLETED"));
    expect(t[report]).toContain(DECIDED);
    const commit = t.findIndex((s) => s.includes("(DebitCommit)"));
    expect(report).toBeLessThan(commit);
    expect(t.findIndex((s) => s === "The switch moves the payment to COMPLETED.")).toBeGreaterThan(commit);
    expect(DECIDED).toMatch(/credit is applied/);
    expect(DECIDED).toMatch(/debit's commit follows/);
  });

  it("orders captions by seq and anchors each to an event of the payment or its nodes", () => {
    const { d, captions: of } = load(timeoutStory(SYNTHETIC_PARAMS.timeout));
    const captions = of(1n);
    const seqs = captions.map((c) => c.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    for (const c of captions) {
      const k = d.kind(c.seq);
      expect(d.txn(c.seq) === 1n || k === EventKind.EvPartition || k === EventKind.EvHeal || k === EventKind.EvCrash || k === EventKind.EvRestart).toBe(true);
    }
  });

  it("names losses, re-sends, the deadline, and the partition in the timeout story", () => {
    const t = texts(timeoutStory(SYNTHETIC_PARAMS.timeout));
    expect(t).toContain("The network cuts the switch off from bank2.");
    expect(t).toContain("The network loses the Credit from the switch to bank2.");
    expect(t).toContain("The switch sends the Credit to bank2 again (trip 2).");
    expect(t).toContain("The switch's credit deadline fires: all 3 copies of the Credit were lost.");
    expect(t).toContain("bank2 answers CANCELLED (CancelReply).");
    expect(t).toContain("The switch moves the payment to REVERSED.");
    expect(t).toContain("The partition between the switch and bank2 heals.");
  });

  it("says the deadline fired before a delayed message arrived, and ends on the violation", () => {
    const captions = load(m05Story(SYNTHETIC_PARAMS.m05)).captions(1n);
    const t = captions.map((c) => c.text);
    expect(t).toContain("The switch's credit deadline fires before the Credit arrives.");
    expect(t).toContain("The Credit from the switch reaches bank2 delayed.");
    expect(t).toContain("bank1 crashes.");
    // The last step says how the payment ends, in one sentence: the payer keeps the money the payee is credited.
    expect(t.at(-1)).toBe(
      "Outcome: the payer keeps the money and the payee gets it too, and the invariant checker stops the run: I3 atomicity is broken at bank2, 500.00 INR.",
    );
    expect(captions.at(-1)?.tone).toBe("violation");
  });

  it("says a copy a tombstone refuses is refused, whether or not it came late", () => {
    const { d, index, models } = load(m05Story(SYNTHETIC_PARAMS.m05));
    const m = models.of(1n);
    if (m === null) throw new Error("no model");
    const events = index.eventsOf(1n);
    const late = m.cars.find((c) => c.msg === MsgKind.MsgCredit && c.delayed);
    const plain = m.cars.find((c) => c.msg === MsgKind.MsgDebitReserve && !c.delayed && !c.lost);
    if (late === undefined || plain === undefined) throw new Error("no cars");
    const tell = (refused: ReadonlySet<number>) =>
      storyCaptions({
        decoder: d,
        events,
        environment: environmentOf(d, events, new Set(m.stations.map((s) => s.node)), m.links),
        facts: m.facts,
        trips: new SendTrips(d, events),
        cars: m.cars.map((c) => (refused.has(c.id) ? { ...c, refused: true } : c)),
        deadlines: m.deadlines,
      });
    const before = tell(new Set());
    expect(before.map((c) => c.text)).toContain("The Credit from the switch reaches bank2 delayed.");
    const after = tell(new Set([late.id, plain.id]));
    expect(after.find((c) => c.seq === late.end)).toEqual({ seq: late.end, text: `The Credit from the switch reaches bank2 delayed${REFUSED}.`, tone: "fault" });
    // An ordinary delivery is not told, unless the tombstone refuses it.
    expect(before.some((c) => c.seq === plain.end)).toBe(false);
    expect(after.find((c) => c.seq === plain.end)?.text).toBe(`The DebitReserve from the switch reaches bank1${REFUSED}.`);
  });

  it("returns nothing for a payment the trace never mentions", () => {
    expect(load(cleanStory(SYNTHETIC_PARAMS.clean)).captions(999n)).toEqual([]);
  });

  it("describes every payment of a long trace without throwing", () => {
    const { index, captions } = load(timeoutStory(SYNTHETIC_PARAMS.timeout));
    for (const p of index.payments()) {
      for (const c of captions(p.txn)) {
        expect(c.text).toMatch(/^[A-Za-z].*\.$/);
        expect(c.text).not.toMatch(/undefined|NaN|—/);
      }
    }
  });
});

describe("freezeSteps", () => {
  it("numbers the cited events and the newest chain events in event order", () => {
    const { d, index, captions } = load(m05Story(SYNTHETIC_PARAMS.m05));
    const seq = index.violations[0] ?? 0;
    const state = new CheckpointIndex(d, 32).stateAt(seq);
    const v = state.violations[0];
    if (v === undefined) throw new Error("no violation");
    const e = explainViolation(v, state, index);
    const steps = freezeSteps(d, captions(1n), index.causalChain(seq), e.cites);
    expect(steps.map((s) => s.n)).toEqual(steps.map((_, i) => i + 1));
    expect(steps.map((s) => s.seq)).toEqual([...steps.map((s) => s.seq)].sort((a, b) => a - b));
    for (const c of e.cites) expect(steps.some((s) => s.seq === c)).toBe(true);
    expect(steps.at(-1)?.seq).toBe(seq);
    expect(steps.length).toBeLessThanOrEqual(7);
    const cancel = steps.find((s) => d.kind(s.seq) === EventKind.EvSend && d.msg(s.seq) === MsgKind.MsgCancelReply);
    expect(cancel?.text).toBe("bank2 answers CANCELLED (CancelReply).");
  });

  it("caps the steps and keeps the cited ones", () => {
    const { d, index, captions } = load(m05Story(SYNTHETIC_PARAMS.m05));
    const seq = index.violations[0] ?? 0;
    const steps = freezeSteps(d, captions(1n), index.causalChain(seq), [seq], 3);
    expect(steps).toHaveLength(3);
    expect(steps.at(-1)?.seq).toBe(seq);
  });
});

const bundled = (story: StoryInfo) => load(new Uint8Array(readFileSync(fileURLToPath(storyUrl(story)))).buffer);

describe("the captions of the bundled stories", () => {
  for (const story of STORIES) {
    it(`tells the ${story.id} story in order, one caption per narrated event`, () => {
      const { d, models } = bundled(story);
      const m = models.of(story.focusTxn);
      const captions = m?.captions ?? [];
      // Every step the caption tells has a frame of the yard.
      for (const c of captions) expect(m?.frameAt(c.seq).seq).toBe(c.seq);
      expect(captions.length).toBeGreaterThan(5);
      for (let i = 1; i < captions.length; i++) expect(captions[i]?.seq ?? 0).toBeGreaterThan(captions[i - 1]?.seq ?? 0);
      for (const c of captions) {
        expect(c.text).not.toMatch(/undefined|NaN|UNKNOWN|—/);
        expect(c.text).toMatch(/\.$/);
      }
      // The switch's terminal push to the PSP reads as a notification, not as a poll answer.
      for (const c of captions) {
        if (d.kind(c.seq) === EventKind.EvSend && isNotification(d, c.seq)) {
          expect(c.text).toMatch(/^The switch notifies the PSP without being asked: the payment is [A-Z_]+ \(StatusReply notification\)\./);
          // Sent at CREDIT_POSTED, a notification of COMPLETED says why the payment is decided before the debit's commit.
          expect(c.text.endsWith(DECIDED) || c.text.endsWith("(StatusReply notification).")).toBe(true);
        }
      }
      if (story.recorded.violation !== null) expect(captions.at(-1)?.tone).toBe("violation");
      // The last step states the outcome in one sentence, and only the last.
      const end = captions.at(-1)?.text ?? "";
      expect(end).toMatch(/^Outcome: .*\.$/);
      expect(end.slice(0, -1)).not.toMatch(/[.!?] /);
      expect(captions.filter((c) => c.text.includes("Outcome:"))).toHaveLength(1);
    });
  }

  it("ends each bundled story on where its money is", () => {
    const end = (id: string) => {
      const story = STORIES.find((s) => s.id === id);
      if (story === undefined) throw new Error(`${id} story missing`);
      return bundled(story).captions(story.focusTxn).at(-1)?.text.split("Outcome: ")[1] ?? "";
    };
    expect(end("clean")).toMatch(/^[\d,.]+ INR moved from the payer at bank\d to the payee at bank\d; the switch ends at COMPLETED, and the PSP ignores its stale client deadline\.$/);
    expect(end("timeout")).toMatch(/^no money moved and the payer at bank\d keeps its [\d,.]+ INR; the switch ends at REVERSED, and the switch ignores .+\.$/);
    expect(end("recovery")).toContain("; the switch ends at COMPLETED, and ");
    expect(end("bug")).toMatch(/^the payer keeps the money and the payee gets it too, and the invariant checker stops the run: I3 atomicity is broken at bank2, [\d,.]+ INR\.$/);
  });

  it("narrates the terminal notification in the clean story", () => {
    const clean = STORIES.find((s) => s.id === "clean");
    if (clean === undefined) throw new Error("clean story missing");
    const texts = bundled(clean).captions(clean.focusTxn).map((c) => c.text);
    expect(texts.some((t) => t.startsWith("The switch notifies the PSP without being asked"))).toBe(true);
  });

  it("marks the first message the switch sends after it restarts in the recovery story", () => {
    const recovery = STORIES.find((s) => s.id === "recovery");
    if (recovery === undefined) throw new Error("recovery story missing");
    const { d, captions: of } = bundled(recovery);
    const captions = of(recovery.focusTxn);
    const restart = captions.findIndex((c) => d.kind(c.seq) === EventKind.EvRestart);
    expect(restart).toBeGreaterThan(0);
    const next = captions.slice(restart + 1).find((c) => d.kind(c.seq) === EventKind.EvSend && d.node(c.seq) === d.node(captions[restart]?.seq ?? 0));
    expect(next?.text).toMatch(/^The switch, back after its outage, /);
    expect(captions.filter((c) => c.text.startsWith("The switch, back after its outage, ") && !c.text.includes("again"))).toHaveLength(1);
  });
});
