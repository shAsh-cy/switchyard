import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { STORIES, storyUrl, type StoryInfo } from "../../fixtures/catalog.ts";
import { EventKind, FlagDelayed, FlagDuplicate, FlagReordered, MsgKind, NodeID, TimerKind } from "../../gen/constants.ts";
import { msgName } from "../model/describe.ts";
import { CheckpointIndex } from "../state/checkpoints.ts";
import { conservation } from "../state/ledgerView.ts";
import { TraceIndex } from "../state/traceIndex.ts";
import { TimelineModel } from "../timeline/model.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import type { Caption } from "./captions.ts";
import { paymentLedger } from "./ledger.ts";
import { PaymentModel, remainingNs, type PaymentSources } from "./model.ts";
import { PaymentModels } from "./models.ts";
import { OUTCOME_WEIGHT, REPEAT_WEIGHT, STEP_MS, STORY_BUDGET_MS, captionForm, storyPace } from "./pace.ts";
import { aspectOf } from "./parts.ts";

// The payment model of every bundled story agrees with the trace and with
// the derivations it reuses. The checks read the fixtures, not event numbers.

function sources(story: StoryInfo): PaymentSources {
  const d = new BinaryTraceDecoder(new Uint8Array(readFileSync(fileURLToPath(storyUrl(story)))).buffer);
  return { decoder: d, index: new TraceIndex(d), model: new TimelineModel(d), checkpoints: new CheckpointIndex(d) };
}

const runs = STORIES.map((story) => {
  const src = sources(story);
  return { id: story.id, story, src, m: new PaymentModel(src, story.focusTxn) };
});

describe.each(runs)("the payment model of $id", ({ story, src, m }) => {
  const d = src.decoder;
  const last = d.length;

  it("names the payment's stations, client first, and links each to the one before it", () => {
    expect(m.stations[0]?.node).toBe(NodeID.NodeClient);
    const lanes = src.model.lanesFor(story.focusTxn).map((l) => l.label);
    expect(m.stations.slice(1).map((s) => s.name)).toEqual(lanes);
    expect(m.links).toHaveLength(m.stations.length - 1);
    for (const l of m.links) {
      expect(m.station(l.up)).toBeDefined();
      expect(m.station(l.down)).toBeDefined();
    }
    expect(m.station(NodeID.NodeClient)?.name).toBe("client");
    expect(m.station(9999)).toBeUndefined();
  });

  it("reads the payment's facts from its Pay", () => {
    expect(m.facts?.txn).toBe(story.focusTxn);
    expect(m.facts?.amount).toBeGreaterThan(0n);
  });

  it("makes one car per flight of the payment, in send order, from its send to its delivery or loss", () => {
    const flights = new Set(src.model.flightsOf(story.focusTxn));
    let clientCars = 0;
    for (const [i, c] of m.cars.entries()) {
      expect(c.id).toBe(i);
      if (i > 0) expect(c.send).toBeGreaterThanOrEqual(m.cars[i - 1]?.send ?? 0);
      expect(d.kind(c.send)).toBe(EventKind.EvSend);
      expect(c.from).toBe(d.node(c.send));
      expect(c.to).toBe(d.peer(c.send));
      expect(c.name).toBe(msgName(d.msg(c.send)));
      expect(c.label.startsWith(c.name)).toBe(true);
      expect(c.trip).toBeGreaterThanOrEqual(1);
      expect(m.links[c.link]).toBeDefined();
      if (c.end <= last) {
        expect([EventKind.EvDeliver, EventKind.EvDrop]).toContain(d.kind(c.end));
        expect(c.lost).toBe(d.kind(c.end) === EventKind.EvDrop);
        // A flagged delivery is the duplicate; where no copy of a send is flagged, every copy after the first is.
        const copies = m.cars.filter((x) => x.send === c.send);
        const flagged = copies.some((x) => x.end <= last && (d.flags(x.end) & FlagDuplicate) !== 0);
        expect(c.duplicate).toBe(flagged ? (d.flags(c.end) & FlagDuplicate) !== 0 : copies.indexOf(c) > 0);
        expect(c.delayed).toBe((d.flags(c.end) & FlagDelayed) !== 0);
        expect(c.reordered).toBe((d.flags(c.end) & FlagReordered) !== 0);
      }
      if (c.kind === "reply") expect(c.outcome).not.toBeNull();
      else expect(c.outcome).toBeNull();
      if (flights.has(c.flight)) continue;
      // The client's Pay and its status polls carry no txn: they are the flights the payment's first events answer.
      expect(c.from === NodeID.NodeClient || c.to === NodeID.NodeClient).toBe(true);
      clientCars++;
    }
    expect(m.cars.length).toBe(flights.size + clientCars);
    expect(m.cars.some((c) => c.msg === MsgKind.MsgClientPay)).toBe(true);
  });

  it("counts the cars that have left at each event for the departure board", () => {
    expect(m.departed(0)).toBe(0);
    expect(m.departed(last)).toBe(m.cars.length);
    for (const c of m.cars) expect(m.departed(c.send)).toBeGreaterThan(c.id);
  });

  it("finds each deadline's timer and the event that armed it", () => {
    for (const dl of m.deadlines) {
      expect(d.kind(dl.seq)).toBe(EventKind.EvTimer);
      expect(dl.armed).toBe(d.causeSeq(dl.seq));
      expect(dl.node).toBe(d.node(dl.seq));
      expect(dl.timer).toBe(d.result(dl.seq));
      expect(Object.values(TimerKind)).toContain(dl.timer);
      expect(dl.dueNs).toBe(d.timeNs(dl.seq));
      expect(remainingNs(dl, dl.dueNs + 1)).toBe(0);
      expect(remainingNs(dl, dl.dueNs - 5)).toBe(5);
    }
  });

  it("lists the step events, each with a frame of the yard", () => {
    expect(m.steps).toEqual(m.captions.map((c) => c.seq));
    for (const s of m.steps) expect(m.frameAt(s).seq).toBe(s);
  });

  it("paces story playback through every step, in order, within the story budget", () => {
    expect(m.pace.seqs).toEqual(m.steps);
    for (let i = 1; i < m.pace.seqs.length; i++) expect(m.pace.seqs[i]).toBeGreaterThan(m.pace.seqs[i - 1] ?? 0);
    expect(m.pace.dwellMs).toHaveLength(m.steps.length);
    const waited = m.pace.dwellMs.slice(0, -1).reduce((a, b) => a + b, 0);
    expect(waited).toBeLessThanOrEqual(STORY_BUDGET_MS + 1e-6);
    for (const ms of m.pace.dwellMs) expect(ms).toBeGreaterThan(0);
  });

  it("starts with the picture before the payment and keeps one frame per change, in event order", () => {
    const f0 = m.frames[0];
    expect(f0?.seq).toBe(0);
    expect(f0?.part).toBe("none");
    expect(f0?.cars).toHaveLength(0);
    expect(m.frameAt(0)).toBe(f0);
    for (let i = 1; i < m.frames.length; i++) expect(m.frames[i]?.seq).toBeGreaterThan(m.frames[i - 1]?.seq ?? 0);
    for (const e of src.index.eventsOf(story.focusTxn)) expect(m.frameAt(e).seq).toBe(e);
  });

  it("returns the frame in effect at any event without building one", () => {
    for (let s = 0; s <= last; s++) {
      const f = m.frameAt(s);
      expect(f.seq).toBeLessThanOrEqual(s);
      expect(m.frameAt(s)).toBe(f);
    }
  });

  it("shows each car on the network from its send to its end", () => {
    for (const f of m.frames) {
      for (const ca of f.cars) {
        expect(ca.car.send).toBeLessThanOrEqual(f.seq);
        if (ca.phase === "running" || ca.phase === "held") expect(ca.car.end).toBeGreaterThan(f.seq);
        if (ca.phase === "arrived") expect(ca.car.lost).toBe(false);
        if (ca.phase === "lost") expect(ca.car.lost).toBe(true);
        // A car stands at its station from its end until its receiver has ignored it, if it does.
        if (ca.phase === "arrived" || ca.phase === "lost") expect(f.seq === ca.car.end || (ca.car.ignored && f.seq <= ca.car.until)).toBe(true);
        if (ca.car.until !== ca.car.end) {
          expect(ca.car.ignored).toBe(true);
          expect(d.kind(ca.car.until)).toBe(EventKind.EvIgnored);
          expect(d.causeSeq(ca.car.until)).toBe(ca.car.end);
        }
      }
    }
  });

  it("agrees with the replayed state, the ledger, and conservation at every frame", () => {
    for (const f of m.frames) {
      if (f.seq === 0) continue;
      const st = src.checkpoints.stateAt(f.seq);
      const v = st.txns.get(story.focusTxn);
      const sw = f.stations.find((s) => s.station.node === NodeID.NodeSwitch);
      const switchSignal = sw?.signals.find((s) => s.side === "switch");
      expect(switchSignal?.state ?? 0).toBe(v?.switchState ?? 0);
      expect(f.route.state).toBe(v?.switchState ?? 0);
      for (const s of f.stations) for (const sig of s.signals) expect(s.down ? true : sig.aspect === aspectOf(sig.state)).toBe(true);
      expect(f.conservation).toBe(conservation(st).status);
      expect(f.ledger).toEqual(m.facts === null ? null : paymentLedger(st, d, src.index.eventsOf(story.focusTxn), f.seq, m.facts));
      // The facts the ledger reads are the replayed payment's.
      if (v !== undefined && v.payer !== 0n) expect([v.payer, v.payee, v.remitter, v.beneficiary]).toEqual([m.facts?.payer, m.facts?.payee, m.facts?.remitter, m.facts?.beneficiary]);
      expect(f.timeNs).toBe(d.timeNs(f.seq));
    }
  });

  it("raises the alarm at the run's violation, and names the car whose delivery broke it", () => {
    const v = src.index.violations.find((s) => d.txn(s) === story.focusTxn);
    const at = m.frames.find((f) => f.violation !== null);
    if (v === undefined) {
      expect(at).toBeUndefined();
      return;
    }
    expect(at?.seq).toBe(v);
    expect(at?.part).toBe("alarm");
    expect(at?.violation?.invariant).toBe(d.result(v));
    expect(at?.violation?.name).toMatch(/^I\d+ /);
    expect(src.index.causalChain(v)).toContain(at?.violation?.car?.end);
  });
});

describe("the bug story", () => {
  const bug = runs.find((r) => r.id === "bug");

  it("ends with conservation unbalanced and the debit voided", () => {
    const f = bug?.m.frames.at(-1);
    expect(f?.conservation).toBe("unbalanced");
    expect(f?.drift).not.toBe(0n);
    expect(f?.stations.flatMap((s) => s.signals.map((g) => g.name))).toContain("DEBIT_VOIDED");
  });
});

describe("PaymentModels", () => {
  const run = runs[0];
  if (run === undefined) throw new Error("no stories");
  const models = new PaymentModels(run.src);

  it("builds a payment's model once and shares it", () => {
    const m = models.of(run.story.focusTxn);
    expect(m?.txn).toBe(run.story.focusTxn);
    expect(models.of(run.story.focusTxn)).toBe(m);
  });

  it("has no model without a payment or for a payment the trace does not record", () => {
    expect(models.of(null)).toBeNull();
    expect(models.of(999_999n)).toBeNull();
    expect(models.of(999_999n)).toBeNull();
  });

  it("gives story playback each payment's pace, and none without a model", () => {
    expect(models.paceOf(run.story.focusTxn)).toBe(models.of(run.story.focusTxn)?.pace);
    expect(models.paceOf(999_999n)).toBeNull();
  });
});

describe("storyPace", () => {
  const caption = (seq: number, text: string, tone: Caption["tone"] = "info"): Caption => ({ seq, text, tone });

  it("reads a caption without its numbers", () => {
    expect(captionForm("The switch sends the Credit to bank2 again (trip 2).")).toBe(captionForm("The switch sends the Credit to bank2 again (trip 10)."));
    expect(captionForm("bank1 posts 105,312.23 INR")).toBe("bank# posts # INR");
  });

  it("gives a repeated step less time and an outcome more, each relative to a new step", () => {
    const p = storyPace([
      caption(1, "The switch sends the Credit again (trip 2)."),
      caption(2, "The switch sends the Credit again (trip 3)."),
      caption(3, "The PSP records PSP_COMPLETED.", "outcome"),
      caption(4, "The end."),
    ]);
    const [first, repeat, outcome] = p.dwellMs;
    expect(repeat).toBeCloseTo((first ?? 0) * REPEAT_WEIGHT);
    expect(outcome).toBeCloseTo((first ?? 0) * OUTCOME_WEIGHT);
    expect(first).toBe(STEP_MS);
  });

  it("scales a long story into the budget", () => {
    const long = Array.from({ length: 200 }, (_, i) => caption(i + 1, `step ${"x".repeat(i)}`));
    const p = storyPace(long);
    expect(p.dwellMs.slice(0, -1).reduce((a, b) => a + b, 0)).toBeCloseTo(STORY_BUDGET_MS);
  });

  it("waits a full step on a story of one step", () => {
    expect(storyPace([caption(5, "only")])).toEqual({ seqs: [5], dwellMs: [STEP_MS] });
    expect(storyPace([])).toEqual({ seqs: [], dwellMs: [] });
  });
});
