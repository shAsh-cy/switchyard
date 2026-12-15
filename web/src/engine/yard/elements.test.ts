import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { STORIES, storyUrl } from "../../fixtures/catalog.ts";
import { EventKind } from "../../gen/constants.ts";
import { PaymentModel } from "../payment/model.ts";
import { partOf } from "../payment/parts.ts";
import { CheckpointIndex } from "../state/checkpoints.ts";
import { TraceIndex } from "../state/traceIndex.ts";
import { TimelineModel } from "../timeline/model.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import { YARD_ELEMENTS, YardScene } from "./scene.ts";

describe("the yard's elements", () => {
  // A kind added to the generated constants fails here until the yard names the element that shows it.
  it.each(Object.entries(EventKind))("shows %s", (_, kind) => {
    const element = YARD_ELEMENTS[partOf(kind)];
    expect(element).toBeTruthy();
    if (kind !== EventKind.EvNone && kind !== EventKind.EvEnd) expect(element).not.toMatch(/^nothing/);
  });

  it.each(STORIES.map((s) => [s.id, s] as const))("names the element each event of %s changes", (_, story) => {
    const d = new BinaryTraceDecoder(new Uint8Array(readFileSync(fileURLToPath(storyUrl(story)))).buffer);
    const m = new PaymentModel({ decoder: d, index: new TraceIndex(d), model: new TimelineModel(d), checkpoints: new CheckpointIndex(d) }, story.focusTxn);
    const scene = new YardScene(m, 890);
    for (const f of m.frames) {
      if (f.seq === 0) continue;
      const caption = m.captions.find((c) => c.seq === f.seq);
      expect(scene.lead(f.seq)).toBe(`Event ${String(f.seq)} changes the ${YARD_ELEMENTS[f.part]}.${caption === undefined ? "" : ` ${caption.text}`}`);
      // A deadline's line in the text says what its note on the panel says.
      for (const da of f.deadlines) {
        if (!da.fired) continue;
        const text = scene.at(f.seq).description.join(" ");
        expect(text).toContain(`${da.deadline.name} of `);
        expect(text).toContain(da.deadline.stale ? ": fires, stale." : ": fires now.");
      }
    }
  });
});
