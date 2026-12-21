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

/**
 * Words the yard's key does not use for what it names: points, a delayed or reordered car. "clamp" is the key's
 * word only as the buffer stop's clamp, on its label.
 */
const OFF_KEY = /\bheld\b|\bclamped\b|fenced|switch's route/;

describe("the yard's words", () => {
  it.each(stories.map((s) => [s.story.id, s] as const))("are the key's words in every frame of %s", (_, { model: m }) => {
    const scene = new YardScene(m, YARD_SIZES[0].width);
    const misses: string[] = [];
    for (const f of scene.all()) {
      const said = [scene.lead(f.seq), ...f.description, ...f.cars.flatMap((c) => c.lines), ...f.texts.flatMap((t) => t.lines)];
      for (const s of said) if (OFF_KEY.test(s)) misses.push(`event ${String(f.seq)}: ${s}`);
      // A reply to a retry is the answer to that trip, on its car as in its caption.
      for (const c of f.cars) {
        if (c.car.kind === "reply" && c.car.answers > 1 && !c.lines.join(" ").includes(`answering trip ${String(c.car.answers)}`)) misses.push(`event ${String(f.seq)}: ${c.car.label} without the trip it answers`);
      }
    }
    for (const c of m.captions) {
      if (OFF_KEY.test(c.text)) misses.push(`caption at event ${String(c.seq)}: ${c.text}`);
      if (/, trip \d/.test(c.text)) misses.push(`caption at event ${String(c.seq)} names a trip without what it answers: ${c.text}`);
    }
    expect(misses.slice(0, 20)).toEqual([]);
  });

  it("tells the answers to a request and to the network's copy of it apart", () => {
    const bug = stories.find((s) => s.story.id === "bug")?.model;
    const texts = bug?.captions.map((c) => c.text) ?? [];
    expect(texts.some((t) => t.includes("(StatusReply, answering a duplicate of trip 2)"))).toBe(true);
    for (let i = 1; i < texts.length; i++) {
      const same = texts[i] === texts[i - 1] && (texts[i] ?? "").includes("answering");
      expect(same, texts[i]).toBe(false);
    }
  });
});
