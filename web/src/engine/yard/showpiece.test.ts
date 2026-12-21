import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { STORIES, storyUrl } from "../../fixtures/catalog.ts";
import { MsgKind } from "../../gen/constants.ts";
import { PaymentModel } from "../payment/model.ts";
import { CheckpointIndex } from "../state/checkpoints.ts";
import { TraceIndex } from "../state/traceIndex.ts";
import { TimelineModel } from "../timeline/model.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import { YardScene } from "./scene.ts";
import { YARD_SIZES } from "./sizes.ts";

// The caught bug (M05, a cancel without a tombstone, caught by I3) as the
// yard shows it, frame by frame. The events are found in the recorded trace,
// never by number, so a re-recorded fixture keeps the test meaningful.

const story = STORIES.find((s) => s.id === "bug");
if (story === undefined) throw new Error("no bug story");
const d = new BinaryTraceDecoder(new Uint8Array(readFileSync(fileURLToPath(storyUrl(story)))).buffer);
const index = new TraceIndex(d);
const model = new PaymentModel({ decoder: d, index, model: new TimelineModel(d), checkpoints: new CheckpointIndex(d) }, story.focusTxn);
const payee = model.facts?.beneficiary ?? -1;
const cancel = model.cars.find((c) => c.msg === MsgKind.MsgCancelReply && c.from === payee && c.outcome === "CANCELLED");
const alarm = model.frames.find((f) => f.violation !== null);
const late = alarm?.violation?.car ?? null;

describe.each(YARD_SIZES)("the caught bug in the yard at $name px", ({ width }) => {
  const scene = new YardScene(model, width);
  const link = model.links.find((l) => l.down === payee)?.id ?? -1;

  it("finds the cancel the payee bank answers, and the Credit that arrives after it", () => {
    expect(cancel).toBeDefined();
    expect(alarm).toBeDefined();
    expect(late?.msg).toBe(MsgKind.MsgCredit);
    // Sent before the cancel was answered, delivered after it: the late car.
    expect(late?.send).toBeLessThan(cancel?.send ?? 0);
    expect(late?.end).toBeGreaterThan(cancel?.send ?? 0);
  });

  it("leaves the buffer stop open where the cancel was answered: no tombstone, no clamp", () => {
    const at = model.frameAt(cancel?.send ?? 0);
    const st = at.stations.find((s) => s.station.node === payee);
    expect(st?.tombstone).toBe(false);
    expect(st?.cancelledWithoutTombstone).toBe(true);
    const f = scene.at(cancel?.send ?? 0);
    expect(f.links[link]?.clamp).toBe("open");
    expect(f.texts.some((t) => t.kind === "tag" && t.lines.includes("CANCELLED, no tombstone"))).toBe(true);
    expect(f.description.join(" ")).toContain("answered CANCELLED, buffer stop open, no tombstone");
    expect(f.description.join(" ")).not.toMatch(/points/);
    // Before the answer, nothing is drawn at the payee's buffer stop.
    expect(scene.at((cancel?.send ?? 1) - 1).links[link]?.clamp).toBe("none");
  });

  it("never clamps the buffer stop: open from the cancel on, the alarm included, with the tag that says why", () => {
    for (const f of scene.all()) {
      if (f.seq < (cancel?.send ?? 0)) continue;
      expect(f.links[link]?.clamp, `event ${String(f.seq)}`).toBe("open");
      const tag = f.texts.find((t) => t.kind === "tag" && t.lines.includes("CANCELLED, no tombstone"));
      expect(tag, `event ${String(f.seq)}`).toBeDefined();
      // The bug's cause is drawn over the alarm's veil.
      expect(tag?.lift).toBe(true);
    }
  });

  it("keeps the late Credit on the network until it rolls through to the payee bank", () => {
    for (const f of scene.all()) {
      if (late === null || f.seq < late.send || f.seq >= late.end) continue;
      const c = f.cars.find((x) => x.car.id === late.id);
      expect(c, `event ${String(f.seq)}`).toBeDefined();
      expect(c?.phase).toBe(late.delayed || late.reordered ? "held" : "running");
    }
  });

  it("raises the alarm as the Credit arrives: not refused, its route isolated, the rest dimmed", () => {
    const f = scene.at(alarm?.seq ?? 0);
    expect(f.alarm).toBe(true);
    const c = f.cars.find((x) => x.car.id === late?.id);
    expect(c?.phase).toBe("arrived");
    expect(c?.offending).toBe(true);
    expect(late?.refused).toBe(false);
    expect(f.links[link]?.isolated).toBe(true);
    expect(f.links.filter((l) => l.isolated)).toHaveLength(1);
    expect(f.cars.every((x) => x.car.link === late?.link)).toBe(true);
    expect(f.texts.find((t) => t.kind === "alarm")?.lines[0]).toMatch(/^I3 /);
    expect(f.texts.find((t) => t.kind === "weighbridge")?.tone).toBe("danger");
    // The weighbridge reads the imbalance as what the I3 violation did, not as what caught it.
    expect(f.texts.find((t) => t.kind === "weighbridge")?.lines[0]).toBe("consequence: unbalanced");
    expect(f.description.join(" ")).toMatch(/Conservation unbalanced, drift \+[\d,.]+ INR: a consequence of the I3 atomicity violation/);
    expect(f.description.join(" ")).toContain(`answered CANCELLED at event ${String(cancel?.send ?? 0)} without a tombstone`);
    expect(scene.lead(alarm?.seq ?? 0)).toMatch(/^Event \d+ changes the alarm: the yard stops\. Outcome: .*the invariant checker stops the run: I3 /);
  });
});
