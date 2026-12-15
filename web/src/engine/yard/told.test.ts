import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { STORIES, storyUrl, type StoryInfo } from "../../fixtures/catalog.ts";
import { MsgKind } from "../../gen/constants.ts";
import { msgName } from "../model/describe.ts";
import { PaymentModel } from "../payment/model.ts";
import { CheckpointIndex } from "../state/checkpoints.ts";
import { TraceIndex } from "../state/traceIndex.ts";
import { TimelineModel } from "../timeline/model.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import { YardScene } from "./scene.ts";
import { YARD_SIZES } from "./sizes.ts";

// What the story and the text alternative say is on the yard is what the yard draws: at every step of every bundled
// story, a car a caption or the text alternative names is drawn, and every car drawn is named in the text
// alternative. A caption may recall a car that is gone ("the Credit was lost"); that is history, not a car on screen.

function model(story: StoryInfo): PaymentModel {
  const d = new BinaryTraceDecoder(new Uint8Array(readFileSync(fileURLToPath(storyUrl(story)))).buffer);
  return new PaymentModel({ decoder: d, index: new TraceIndex(d), model: new TimelineModel(d), checkpoints: new CheckpointIndex(d) }, story.focusTxn);
}

const NAMES = Object.values(MsgKind)
  .filter((k) => k !== MsgKind.MsgNone)
  .map(msgName);

/** The clauses of a deadline's caption that recall what became of a car before it fired. */
const HISTORY = /: (?:the|all \d+ copies of the|no) \w+ (?:was lost|were lost|has arrived)/g;

/** The message names a text names as cars, by whole word: "Status" is not named by "StatusReply". */
function named(text: string): string[] {
  const now = text.replace(HISTORY, "");
  return NAMES.filter((n) => new RegExp(`\\b${n}\\b`).test(now));
}

const stories = STORIES.map((s) => ({ story: s, model: model(s) }));

describe.each(YARD_SIZES)("the yard's words at $name px", (size) => {
  it.each(stories.map((s) => [s.story.id, s] as const))("name only the cars drawn, and every car drawn, at each step of %s", (_, { model: m }) => {
    const scene = new YardScene(m, size.width);
    const misses: string[] = [];
    for (const c of m.captions) {
      const f = scene.at(c.seq);
      const drawn = new Set(f.cars.map((x) => x.car.name));
      const lead = scene.lead(c.seq);
      const alt = [lead, ...f.description].join(" ");
      for (const n of named(c.text)) if (!drawn.has(n)) misses.push(`event ${String(c.seq)}: the caption names a ${n} the yard does not draw`);
      for (const n of named(alt)) if (!drawn.has(n)) misses.push(`event ${String(c.seq)}: the text alternative names a ${n} the yard does not draw`);
      for (const x of f.cars) if (!f.description.join(" ").includes(x.car.label)) misses.push(`event ${String(c.seq)}: a drawn ${x.car.label} the text alternative leaves out`);
      if (/\ba car\b/.test(lead) && !f.cars.some((x) => x.phase === "arrived" && x.car.ignored)) misses.push(`event ${String(c.seq)}: the lead tells of a car the yard does not draw`);
    }
    expect(misses.slice(0, 20)).toEqual([]);
  });
});
