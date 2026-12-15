import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { STORIES, storyUrl, type StoryInfo } from "../../fixtures/catalog.ts";
import { EventKind, PSPState, SwitchState } from "../../gen/constants.ts";
import { invariantName, isNotification, isReply, messageResult, msgName, stateName, timerName } from "../model/describe.ts";
import { CheckpointIndex } from "../state/checkpoints.ts";
import { TraceIndex } from "../state/traceIndex.ts";
import { TimelineModel } from "../timeline/model.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import type { PaymentSources } from "./model.ts";
import { PaymentModels } from "./models.ts";
import { aspectOf } from "./parts.ts";
import { outcomeAspect } from "./messageText.ts";
import { carText, RunTraffic } from "./traffic.ts";

// The train graph's names for the run's traffic agree with the payment model for the selected payment and with the
// trace's own derivations for the rest, in every bundled story.

function sources(story: StoryInfo): PaymentSources {
  const d = new BinaryTraceDecoder(new Uint8Array(readFileSync(fileURLToPath(storyUrl(story)))).buffer);
  return { decoder: d, index: new TraceIndex(d), model: new TimelineModel(d), checkpoints: new CheckpointIndex(d) };
}

const FINAL = new Set<number>([SwitchState.SwitchCompleted, SwitchState.SwitchFailed, SwitchState.SwitchReversed, PSPState.PSPCompleted, PSPState.PSPFailed, PSPState.PSPReversed]);

const runs = STORIES.map((story) => ({ id: story.id, story, src: sources(story) }));

describe.each(runs)("the traffic of $id", ({ story, src }) => {
  const d = src.decoder;
  const payment = new PaymentModels(src).of(story.focusTxn);
  const withPayment = new RunTraffic(src.model, payment);
  const without = new RunTraffic(src.model, null);

  it("names the payment's messages from its cars", () => {
    expect(payment).not.toBeNull();
    for (const c of payment?.cars ?? []) {
      const m = withPayment.message(c.flight);
      expect(m.name).toBe(c.name);
      expect(m.reply).toBe(c.kind === "reply");
      expect(m.notification).toBe(c.notification);
      expect(m.outcome).toBe(c.outcome === null || c.reason === null ? c.outcome : `${c.outcome} (${c.reason})`);
      expect(m.aspect).toBe(outcomeAspect(c.outcome));
    }
  });

  it("writes each message once, in its full and short forms, shared by every view", () => {
    for (const c of payment?.cars ?? []) {
      const m = withPayment.message(c.flight);
      expect(carText(c)).toStrictEqual(m);
      expect(withPayment.sent(c.send)).toBe(m);
      expect(m.full).toBe(m.outcome === null ? m.name : `${m.name} ${m.outcome}`);
      expect(m.short).toBe(m.notification ? m.full : m.name);
    }
  });

  it("names every message of the run as the trace does, with or without the payment", () => {
    for (let i = 0; i < src.model.flightCount; i++) {
      const send = src.model.flightSend[i] ?? 0;
      for (const t of [withPayment, without]) {
        const m = t.message(i);
        expect(m.name).toBe(msgName(d.msg(send)));
        const r = messageResult(d, send);
        expect(m.outcome).toBe(r.outcome !== null && r.reason !== null ? `${r.outcome} (${r.reason})` : r.outcome);
        expect(m.reply).toBe(isReply(d.msg(send)));
        expect(m.notification).toBe(isNotification(d, send));
        expect(t.message(i)).toBe(m);
      }
    }
  });

  it("names every transition, timer, and violation as the trace does, and nothing else", () => {
    for (let s = 1; s <= d.length; s++) {
      for (const t of [withPayment, without]) {
        const e = t.event(s);
        expect(t.event(s)).toBe(e);
        switch (d.kind(s)) {
          case EventKind.EvTransition:
            expect(e?.text).toBe(stateName(d.stateTo(s)));
            expect(e?.aspect).toBe(aspectOf(d.stateTo(s)));
            expect(e?.terminal).toBe(FINAL.has(d.stateTo(s)));
            break;
          case EventKind.EvTimer:
            expect(e?.text).toBe(timerName(d.result(s)));
            break;
          case EventKind.EvViolation:
            expect(e).toEqual({ text: `${invariantName(d.result(s))} broken`, aspect: "danger", terminal: true });
            break;
          default:
            expect(e).toBeNull();
        }
      }
    }
  });
});

describe("outcomeAspect", () => {
  it("gives each outcome the aspect of the state it reports", () => {
    expect(outcomeAspect(null)).toBe("dark");
    expect(outcomeAspect("CREDITED")).toBe("clear");
    expect(outcomeAspect("COMPLETED")).toBe("clear");
    expect(outcomeAspect("DECLINED")).toBe("danger");
    expect(outcomeAspect("REJECTED")).toBe("danger");
    expect(outcomeAspect("VOIDED")).toBe("reversed");
    expect(outcomeAspect("RESERVED")).toBe("caution");
    expect(outcomeAspect("PENDING")).toBe("caution");
    expect(outcomeAspect("UNKNOWN")).toBe("caution");
  });
});
