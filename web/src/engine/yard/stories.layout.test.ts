import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { STORIES, storyUrl, type StoryInfo } from "../../fixtures/catalog.ts";
import { PaymentModel } from "../payment/model.ts";
import { CheckpointIndex } from "../state/checkpoints.ts";
import { TraceIndex } from "../state/traceIndex.ts";
import { overlaps, type Box } from "../timeline/labels.ts";
import { TimelineModel } from "../timeline/model.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import { ADVANCE_PX, LINE_PX } from "./geometry.ts";
import { YardScene, type SceneFrame, type TextItem } from "./scene.ts";
import { YARD_SIZES } from "./sizes.ts";

// Every frame of every bundled story, at every yard width the recorder lays
// out, is legible: no label overlaps another, every label fits its box and
// the canvas, every car is placed and labelled with its message name, and
// every signal is named. The checks read the fixtures, not event numbers,
// so they hold when the stories are recorded again.

function model(story: StoryInfo): PaymentModel {
  const d = new BinaryTraceDecoder(new Uint8Array(readFileSync(fileURLToPath(storyUrl(story)))).buffer);
  return new PaymentModel({ decoder: d, index: new TraceIndex(d), model: new TimelineModel(d), checkpoints: new CheckpointIndex(d) }, story.focusTxn);
}

interface Label {
  readonly what: string;
  readonly box: Box;
}

/** The box a text item's lines take, from the top left of its box. */
function inked(t: TextItem): Box {
  return { x: t.box.x, y: t.box.y, w: Math.max(...t.lines.map((l) => l.length)) * ADVANCE_PX, h: t.lines.length * LINE_PX };
}

function labels(scene: YardScene, f: SceneFrame): Label[] {
  return [
    ...scene.fixed.map((t) => ({ what: `${t.kind} ${t.lines.join(" ")}`, box: t.box })),
    ...f.texts.map((t) => ({ what: `${t.kind} ${t.lines.join(" ")}`, box: t.box })),
    ...f.signals.map((s) => ({ what: `signal ${s.name}`, box: s.box })),
    ...f.cars.map((c) => ({ what: `car ${c.lines.join(" ")}`, box: c.box })),
  ];
}

const stories = STORIES.map((s) => ({ story: s, model: model(s) }));

describe.each(YARD_SIZES)("the yard at $name px", (size) => {
  it.each(stories.map((s) => [s.story.id, s] as const))("draws every frame of %s legibly", (_, { model: m }) => {
    const scene = new YardScene(m, size.width);
    const g = scene.geometry;
    const misses: string[] = [];
    for (const f of scene.all()) {
      const all = labels(scene, f);
      for (const [i, a] of all.entries()) {
        const b = a.box;
        if (b.x < 0 || b.y < 0 || b.x + b.w > g.width || b.y + b.h > g.height) misses.push(`event ${f.seq}: ${a.what} leaves the canvas`);
        for (const c of all.slice(i + 1)) if (overlaps(a.box, c.box)) misses.push(`event ${f.seq}: ${a.what} overlaps ${c.what}`);
      }
      for (const t of [...scene.fixed, ...f.texts]) {
        const ink = inked(t);
        if (ink.w > t.box.w || ink.h > t.box.h) misses.push(`event ${f.seq}: ${t.kind} ${t.lines.join(" ")} does not fit its box`);
      }
      for (const c of f.cars) if (c.lines[0] !== c.car.name) misses.push(`event ${f.seq}: a car without its name`);
      for (const s of f.signals) if (s.name === "") misses.push(`event ${f.seq}: an unnamed signal`);
      if (f.overflow > 0) misses.push(`event ${f.seq}: ${f.overflow} cars or car words without room`);
      const model = m.frameAt(f.seq);
      const shown = model.violation?.car != null ? model.cars.length + 1 : model.cars.length;
      if (!f.alarm && f.cars.length !== shown) misses.push(`event ${f.seq}: ${shown - f.cars.length} cars not drawn`);
    }
    expect(misses.slice(0, 20)).toEqual([]);
  });
});
