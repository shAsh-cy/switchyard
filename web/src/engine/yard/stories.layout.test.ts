import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { STORIES, storyUrl, type StoryInfo } from "../../fixtures/catalog.ts";
import { PaymentModel } from "../payment/model.ts";
import { CheckpointIndex } from "../state/checkpoints.ts";
import { TraceIndex } from "../state/traceIndex.ts";
import { overlaps, type Box } from "../geometry.ts";
import { TimelineModel } from "../timeline/model.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import { NodeID } from "../../gen/constants.ts";
import { ADVANCE_PX, CAR_CLEARANCE, LINE_PX } from "./geometry.ts";
import { YardScene, carText, type SceneFrame, type TextItem } from "./scene.ts";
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

/** The box a text item's lines take, from the top left of its box: the route's states in the junction's type. */
function inked(t: TextItem, advance = ADVANCE_PX): Box {
  const a = t.kind === "route" ? advance : ADVANCE_PX;
  return { x: t.box.x, y: t.box.y, w: Math.max(...t.lines.map((l) => l.length)) * a, h: t.lines.length * LINE_PX };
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
        const ink = inked(t, g.junction.advance);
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

describe.each(YARD_SIZES)("the yard's cars at $name px", (size) => {
  it.each(stories.map((s) => [s.story.id, s] as const))("sit on the section between their stations in every frame of %s", (_, { model: m }) => {
    const scene = new YardScene(m, size.width);
    const misses: string[] = [];
    for (const f of scene.all()) {
      for (const c of f.cars) {
        const { from, to } = c.car;
        const lg = scene.geometry.links.find((l) => (l.up === from && l.down === to) || (l.up === to && l.down === from));
        const places = lg === undefined ? [] : [...lg.slots, ...(lg.loop === null ? [] : [lg.loop])];
        if (!places.includes(c.box)) misses.push(`event ${f.seq}: ${c.car.name} from node ${from} to node ${to} is not on their section`);
        // Every copy the network made says so, and a car a tombstone turned back says it was refused.
        if (c.car.duplicate && !c.lines.some((l) => l.includes("duplicate"))) misses.push(`event ${f.seq}: an unmarked duplicate ${c.car.name}`);
        if (c.refused && !c.lines.some((l) => l.includes("refused"))) misses.push(`event ${f.seq}: an unmarked refused ${c.car.name}`);
        // The text alternative puts the car where it is drawn: on the passing loop only when it is on the loop's place.
        const said = carText(c);
        const section = `${m.station(from)?.name ?? ""} to ${m.station(to)?.name ?? ""}:`;
        if (!f.description.some((l) => l.startsWith(section) && l.includes(said))) misses.push(`event ${f.seq}: ${c.car.name} is not described on its section`);
        const onLoop = lg?.loop != null && c.box === lg.loop;
        if (said.includes("passing loop") !== onLoop) misses.push(`event ${f.seq}: ${c.car.name} is drawn ${onLoop ? "on" : "off"} the passing loop but described ${onLoop ? "off" : "on"} it`);
        if (c.onLoop !== onLoop) misses.push(`event ${f.seq}: ${c.car.name} marked ${c.onLoop ? "on" : "off"} the loop it is ${onLoop ? "on" : "off"}`);
      }
      // No two cars come close enough for a ring or an outline around one to touch the other.
      for (const [i, a] of f.cars.entries()) {
        for (const b of f.cars.slice(i + 1)) if (overlaps(a.box, b.box, CAR_CLEARANCE)) misses.push(`event ${f.seq}: ${a.car.name} and ${b.car.name} are closer than ${String(CAR_CLEARANCE)} px`);
      }
    }
    expect(misses.slice(0, 20)).toEqual([]);
  });
});

describe("a payment whose payer is bank2", () => {
  const timeout = stories.find((s) => s.story.id === "timeout");
  it("is the timeout story, so the stories cover a payer bank drawn first that comes second in bank order", () => {
    const f = timeout?.model.facts;
    expect(f?.remitter).toBe(NodeID.FirstBank + 1);
    expect(f?.beneficiary).toBe(NodeID.FirstBank);
  });

  it.each(YARD_SIZES)("draws bank2's ReserveReply on the section from bank2 to the switch at $name px", (size) => {
    const m = timeout?.model;
    if (m === undefined) throw new Error("no timeout story");
    const scene = new YardScene(m, size.width);
    const reply = m.cars.find((c) => c.name === "ReserveReply");
    if (reply === undefined) throw new Error("no ReserveReply");
    expect(reply.from).toBe(NodeID.FirstBank + 1);
    const lg = scene.geometry.links[reply.link];
    expect(lg?.down).toBe(NodeID.FirstBank + 1);
    const plate = scene.geometry.plates.find((p) => p.node === NodeID.FirstBank + 1);
    const f = scene.at(reply.send);
    const item = f.cars.find((c) => c.car === reply);
    if (item === undefined || plate === undefined || lg === undefined) throw new Error("not drawn");
    expect([...lg.slots, ...(lg.loop === null ? [] : [lg.loop])]).toContain(item.box);
    // The text alternative says the same section the car is drawn on.
    expect(f.description.find((l) => l.startsWith("bank2 to switch:"))).toContain("ReserveReply");
  });
});

