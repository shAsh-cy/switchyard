import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { STORIES, storyUrl, type StoryInfo } from "../../fixtures/catalog.ts";
import { isNotification } from "../model/describe.ts";
import { EventKind, MsgKind } from "../../gen/constants.ts";
import { SYNTHETIC_PARAMS, cleanStory, m05Story, timeoutStory } from "../fixtures/stories.ts";
import { CheckpointIndex } from "../state/checkpoints.ts";
import { TraceIndex } from "../state/traceIndex.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import { explainViolation } from "../model/explain.ts";
import { captionIndexAt, narrate, ordinal } from "./narrate.ts";
import { freezeSteps } from "./steps.ts";

function load(buf: ArrayBuffer) {
  const d = new BinaryTraceDecoder(buf);
  return { d, index: new TraceIndex(d) };
}

const texts = (buf: ArrayBuffer, txn = 1n) => {
  const { d, index } = load(buf);
  return narrate(d, index, txn).map((c) => c.text);
};

describe("narrate", () => {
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

  it("orders captions by seq and anchors each to an event of the payment or its nodes", () => {
    const { d, index } = load(timeoutStory(SYNTHETIC_PARAMS.timeout));
    const captions = narrate(d, index, 1n);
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
    expect(t).toContain("The switch sends the Credit to bank2 for the 2nd time.");
    expect(t).toContain("The switch's credit deadline fires: all 3 copies of the Credit were lost.");
    expect(t).toContain("bank2 answers CANCELLED (CancelReply).");
    expect(t).toContain("The switch moves the payment to REVERSED.");
    expect(t).toContain("The partition between the switch and bank2 heals.");
  });

  it("says the deadline fired before a late message arrived, and ends on the violation", () => {
    const { d, index } = load(m05Story(SYNTHETIC_PARAMS.m05));
    const captions = narrate(d, index, 1n);
    const t = captions.map((c) => c.text);
    expect(t).toContain("The switch's credit deadline fires before the Credit arrives.");
    expect(t).toContain("The Credit from the switch reaches bank2 late.");
    expect(t).toContain("bank1 crashes.");
    expect(t.at(-1)).toBe("The invariant checker stops the run: I3 atomicity is broken at bank2, 500.00 INR.");
    expect(captions.at(-1)?.tone).toBe("violation");
  });

  it("finds the caption in effect at any seq", () => {
    const { d, index } = load(cleanStory(SYNTHETIC_PARAMS.clean));
    const captions = narrate(d, index, 1n);
    const first = captions[0]?.seq ?? 0;
    expect(captionIndexAt(captions, 0)).toBe(-1);
    expect(captionIndexAt(captions, first)).toBe(0);
    expect(captionIndexAt(captions, d.length)).toBe(captions.length - 1);
    const second = captions[1]?.seq ?? 0;
    expect(captionIndexAt(captions, second - 1)).toBe(second - 1 >= first ? 0 : -1);
  });

  it("returns nothing for a payment the trace never mentions", () => {
    const { d, index } = load(cleanStory(SYNTHETIC_PARAMS.clean));
    expect(narrate(d, index, 999n)).toEqual([]);
  });

  it("describes every payment of a long trace without throwing", () => {
    const { d, index } = load(timeoutStory(SYNTHETIC_PARAMS.timeout));
    for (const p of index.payments()) {
      for (const c of narrate(d, index, p.txn)) {
        expect(c.text).toMatch(/^[A-Za-z].*\.$/);
        expect(c.text).not.toMatch(/undefined|NaN|—/);
      }
    }
  });
});

describe("freezeSteps", () => {
  it("numbers the cited events and the newest chain events in event order", () => {
    const { d, index } = load(m05Story(SYNTHETIC_PARAMS.m05));
    const seq = index.violations[0] ?? 0;
    const state = new CheckpointIndex(d, 32).stateAt(seq);
    const v = state.violations[0];
    if (v === undefined) throw new Error("no violation");
    const e = explainViolation(v, state, index);
    const steps = freezeSteps(d, narrate(d, index, 1n), index.causalChain(seq), e.cites);
    expect(steps.map((s) => s.n)).toEqual(steps.map((_, i) => i + 1));
    expect(steps.map((s) => s.seq)).toEqual([...steps.map((s) => s.seq)].sort((a, b) => a - b));
    for (const c of e.cites) expect(steps.some((s) => s.seq === c)).toBe(true);
    expect(steps.at(-1)?.seq).toBe(seq);
    expect(steps.length).toBeLessThanOrEqual(7);
    const cancel = steps.find((s) => d.kind(s.seq) === EventKind.EvSend && d.msg(s.seq) === MsgKind.MsgCancelReply);
    expect(cancel?.text).toBe("bank2 answers CANCELLED (CancelReply).");
  });

  it("caps the steps and keeps the cited ones", () => {
    const { d, index } = load(m05Story(SYNTHETIC_PARAMS.m05));
    const seq = index.violations[0] ?? 0;
    const steps = freezeSteps(d, narrate(d, index, 1n), index.causalChain(seq), [seq], 3);
    expect(steps).toHaveLength(3);
    expect(steps.at(-1)?.seq).toBe(seq);
  });
});

const bundled = (story: StoryInfo) => load(new Uint8Array(readFileSync(fileURLToPath(storyUrl(story)))).buffer);

describe("narrate over the bundled stories", () => {
  for (const story of STORIES) {
    it(`tells the ${story.id} story in order, one caption per narrated event`, () => {
      const { d, index } = bundled(story);
      const captions = narrate(d, index, story.focusTxn);
      expect(captions.length).toBeGreaterThan(5);
      for (let i = 1; i < captions.length; i++) expect(captions[i]?.seq ?? 0).toBeGreaterThan(captions[i - 1]?.seq ?? 0);
      for (const c of captions) {
        expect(c.text).not.toMatch(/undefined|NaN|UNKNOWN|—/);
        expect(c.text).toMatch(/\.$/);
      }
      // The switch's terminal push to the PSP reads as a notification, not as a poll answer.
      for (const c of captions) {
        if (d.kind(c.seq) === EventKind.EvSend && isNotification(d, c.seq)) {
          expect(c.text).toMatch(/^The switch notifies the PSP without being asked: the payment is [A-Z_]+ \(StatusReply notification\)\.$/);
        }
      }
      if (story.recorded.violation !== null) expect(captions.at(-1)?.tone).toBe("violation");
    });
  }

  it("narrates the terminal notification in the clean story", () => {
    const clean = STORIES.find((s) => s.id === "clean");
    if (clean === undefined) throw new Error("clean story missing");
    const { d, index } = bundled(clean);
    const texts = narrate(d, index, clean.focusTxn).map((c) => c.text);
    expect(texts.some((t) => t.startsWith("The switch notifies the PSP without being asked"))).toBe(true);
  });

  it("marks the first message the switch sends after it restarts in the recovery story", () => {
    const recovery = STORIES.find((s) => s.id === "recovery");
    if (recovery === undefined) throw new Error("recovery story missing");
    const { d, index } = bundled(recovery);
    const captions = narrate(d, index, recovery.focusTxn);
    const restart = captions.findIndex((c) => d.kind(c.seq) === EventKind.EvRestart);
    expect(restart).toBeGreaterThan(0);
    const next = captions.slice(restart + 1).find((c) => d.kind(c.seq) === EventKind.EvSend && d.node(c.seq) === d.node(captions[restart]?.seq ?? 0));
    expect(next?.text).toMatch(/^The switch, back after its outage, /);
    expect(captions.filter((c) => c.text.startsWith("The switch, back after its outage, ") && !c.text.includes("again"))).toHaveLength(1);
  });
});

describe("ordinal", () => {
  it("writes ordinals in figures, with the teens as th", () => {
    expect([1, 2, 3, 4, 10, 11, 12, 13, 21, 22, 103, 112].map(ordinal)).toEqual(["1st", "2nd", "3rd", "4th", "10th", "11th", "12th", "13th", "21st", "22nd", "103rd", "112th"]);
  });
});
