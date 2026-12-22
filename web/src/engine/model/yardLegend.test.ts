import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { STORIES, type StoryInfo } from "../../fixtures/catalog.ts";
import { PaymentModel } from "../payment/model.ts";
import { EngineError, type SimEngine } from "../sim/engine.ts";
import { FixtureSimEngine } from "../sim/fixtureEngine.ts";
import { CheckpointIndex } from "../state/checkpoints.ts";
import { TraceIndex } from "../state/traceIndex.ts";
import { TimelineModel } from "../timeline/model.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import type { YardPalette, YardRenderer } from "../yard/renderer.ts";
import { CLAMP_ON, NO_CLAMP, type SceneFrame, YardScene } from "../yard/scene.ts";
import { YARD_SIZES } from "../yard/sizes.ts";
import { ELEMENT_TEXT, MIN_HIT, YARD_ELEMENTS, elementsAt, legendSpots, type LegendSpot } from "./yardLegend.ts";
import { YardLegend, type LegendView } from "./yardLegendStage.ts";

const disk = {
  async load(story: StoryInfo) {
    return new Uint8Array(await readFile(join(process.cwd(), "src/fixtures", story.file))).buffer;
  },
};

async function sceneOf(id: string, width: number): Promise<YardScene> {
  const story = STORIES.find((s) => s.id === id);
  if (story === undefined) throw new Error(`no story ${id}`);
  const d = new BinaryTraceDecoder(await disk.load(story));
  const model = new PaymentModel({ decoder: d, index: new TraceIndex(d), model: new TimelineModel(d), checkpoints: new CheckpointIndex(d) }, story.focusTxn);
  return new YardScene(model, width);
}

/** A renderer that records what it was asked to do. */
class Recorder implements YardRenderer {
  readonly calls: string[] = [];
  resize(w: number, h: number): void {
    this.calls.push(`resize ${String(w)}x${String(h)}`);
  }
  setScene(scene: YardScene | null): void {
    this.calls.push(scene === null ? "scene none" : "scene");
  }
  setPalette(): void {
    this.calls.push("palette");
  }
  setSelection(): void {
    this.calls.push("selection");
  }
  render(to: SceneFrame): void {
    this.calls.push(`render ${String(to.seq)}`);
  }
}

function ready(v: LegendView): Extract<LegendView, { kind: "ready" }> {
  if (v.kind !== "ready") throw new Error(`legend is ${v.kind}`);
  return v;
}

describe("the yard's legend", () => {
  it("writes a name and a text for every element", () => {
    for (const e of YARD_ELEMENTS) {
      expect(ELEMENT_TEXT[e].name.length, e).toBeGreaterThan(0);
      expect(ELEMENT_TEXT[e].text.length, e).toBeGreaterThan(40);
    }
  });

  describe.each(YARD_SIZES)("at $name px", ({ width }) => {
    it("finds every drawn element of every frame of every story, inside the yard, large enough to point at", async () => {
      for (const story of STORIES) {
        const scene = await sceneOf(story.id, width);
        for (const f of scene.all()) {
          const spots = legendSpots(scene, f.seq);
          const keys = new Set(spots.map((s) => s.key));
          expect(keys.size, `${story.id} at ${String(f.seq)}`).toBe(spots.length);
          for (const s of spots) {
            expect(s.title.length).toBeGreaterThan(0);
            expect(s.box.w).toBeGreaterThanOrEqual(MIN_HIT);
            expect(s.box.h).toBeGreaterThanOrEqual(MIN_HIT);
            expect(s.box.x + s.box.w / 2).toBeGreaterThanOrEqual(0);
            expect(s.box.x + s.box.w / 2).toBeLessThanOrEqual(width);
            expect(s.box.y + s.box.h / 2).toBeLessThanOrEqual(scene.geometry.height);
          }
          // One spot per station, signal, car, and section of the frame.
          const count = (e: LegendSpot["element"]) => spots.filter((s) => s.element === e).length;
          expect(count("station")).toBe(scene.geometry.plates.length);
          expect(count("section")).toBe(scene.geometry.links.length);
          expect(count("signal")).toBe(f.signals.length);
          expect(count("car")).toBe(f.cars.length);
          expect(count("points")).toBe(1);
          expect(count("alarm")).toBe(f.alarm ? 1 : 0);
          expect(count("lock")).toBe(f.plates.filter((p) => p.committing).length);
          expect(count("buffer")).toBe(f.links.filter((l) => l.refused || l.clamp !== "none").length);
          expect(count("guard")).toBe(f.links.filter((l) => l.guard !== null).length);
        }
      }
    });
  });

  it("lists spots in reading order and stacks a car over its section", async () => {
    const scene = await sceneOf("clean", YARD_SIZES[0].width);
    const f = scene.all().find((x) => x.cars.length > 0);
    if (f === undefined) throw new Error("no frame with a car");
    const spots = legendSpots(scene, f.seq);
    for (let i = 1; i < spots.length; i++) {
      const a = spots[i - 1]?.box;
      const b = spots[i]?.box;
      if (a === undefined || b === undefined) continue;
      expect(a.y < b.y || (a.y === b.y && a.x <= b.x)).toBe(true);
    }
    const car = spots.find((s) => s.element === "car");
    const section = spots.find((s) => s.element === "section");
    expect(car?.layer).toBeGreaterThan(section?.layer ?? Infinity);
    expect(car?.detail).toMatch(/^A (request|reply) from \w+ to \w+\./);
    expect(spots.find((s) => s.element === "station" && s.key === "station-2")?.detail).toContain("state machine");
    expect(spots.find((s) => s.element === "points")?.detail).toMatch(/^Current state [A-Z_]+\.$/);
  });

  it("describes what is on each section", async () => {
    const scene = await sceneOf("timeout", YARD_SIZES[0].width);
    const details = new Set(scene.all().flatMap((f) => legendSpots(scene, f.seq).filter((s) => s.element === "section").map((s) => s.detail)));
    expect(details).toContain("Nothing is on it.");
    expect([...details].some((d) => d.startsWith("A request is on its way"))).toBe(true);
  });

  it("keeps the buffer stop's ring off its station's nameplate text", async () => {
    // The ring a chosen spot shows: a 2 px outline 1 px outside its box; nameplate text starts 6 px inside the plate.
    const RING = 3;
    const TEXT_INSET = 6;
    for (const id of ["timeout", "bug"]) {
      for (const size of YARD_SIZES) {
        const scene = await sceneOf(id, size.width);
        const g = scene.geometry;
        for (const f of scene.all()) {
          for (const s of legendSpots(scene, f.seq).filter((x) => x.element === "buffer")) {
            const link = g.links[Number(s.key.slice("buffer-".length))];
            const plate = g.plates.find((p) => p.node === link?.down)?.box;
            if (plate === undefined) throw new Error(`no plate for ${s.key}`);
            const clear =
              s.box.x + s.box.w + RING <= plate.x + TEXT_INSET ||
              s.box.x - RING >= plate.x + plate.w - TEXT_INSET ||
              s.box.y + s.box.h + RING <= plate.y + TEXT_INSET ||
              s.box.y - RING >= plate.y + plate.h - TEXT_INSET;
            expect(clear, `${id} ${String(size.width)} ${s.key}`).toBe(true);
            expect(Math.min(s.box.w, s.box.h)).toBeGreaterThanOrEqual(MIN_HIT);
          }
        }
      }
    }
  });

  it("counts the bank's clamp as the buffer stop, locked with a tombstone and open without one", async () => {
    const detail = async (id: string) => {
      const scene = await sceneOf(id, YARD_SIZES[0].width);
      return new Set(scene.all().flatMap((f) => legendSpots(scene, f.seq).filter((s) => s.element === "buffer").map((s) => s.detail)));
    };
    expect([...(await detail("timeout"))].some((d) => /^Locked: bank\d holds a tombstone/.test(d))).toBe(true);
    expect([...(await detail("bug"))].some((d) => d.startsWith("Open: bank2 answered a cancel CANCELLED without a tombstone"))).toBe(true);
    expect(ELEMENT_TEXT.buffer.text).toMatch(/clamp goes on, solid with a lock.*place stays empty, dashed/);
    expect(ELEMENT_TEXT.buffer.text).toContain(`"${NO_CLAMP}"`);
    expect(ELEMENT_TEXT.buffer.text).toContain(`"${CLAMP_ON}"`);
    // Points name the switch's state machine only.
    for (const e of YARD_ELEMENTS) if (e !== "points" && e !== "signal") expect(ELEMENT_TEXT[e].text, e).not.toMatch(/points/i);
  });

  it("names the elements a frame shows", async () => {
    const scene = await sceneOf("bug", YARD_SIZES[3].width);
    const alarm = scene.all().find((f) => f.alarm);
    if (alarm === undefined) throw new Error("the bug story has no alarm");
    expect(elementsAt(scene, alarm.seq).has("alarm")).toBe(true);
  });
});

describe("YardLegend", () => {
  const engine = () => new FixtureSimEngine({ source: disk });

  it("loads a moment per story it draws, the bug's on its alarm, and draws the chosen one at the width given", async () => {
    const legend = new YardLegend(engine());
    expect(legend.view.get().kind).toBe("loading");
    await legend.load();
    let v = ready(legend.view.get());
    expect(v.moments.map((m) => m.id)).toEqual(["clean", "timeout", "bug", "bug"]);
    // A story drawn twice names its moments.
    const bug = STORIES.find((s) => s.id === "bug")?.title ?? "";
    expect(v.moments.slice(2).map((m) => m.title)).toEqual([`${bug}, before the alarm`, `${bug}, at the alarm`]);
    expect(v.moments[0]?.title).toBe(STORIES.find((s) => s.id === "clean")?.title);
    // No width yet: nothing to lay controls over.
    expect(v.spots).toEqual([]);
    expect(v.shown.has("alarm")).toBe(true);
    expect(v.shown.get("station")).toEqual([0, 1, 2, 3]);
    // The buffer stop: locked in the timeout, open in the caught bug before
    // its alarm, and still open at the alarm, where it is the bug's cause.
    expect(v.shown.get("buffer")).toEqual([1, 2, 3]);
    expect(v.shown.get("alarm")).toEqual([3]);

    const r = new Recorder();
    legend.attach(r);
    legend.resize(YARD_SIZES[0].width, 2);
    v = ready(legend.view.get());
    expect(v.height).toBeGreaterThan(0);
    expect(v.spots.length).toBeGreaterThan(10);
    expect(r.calls).toContain(`resize ${String(YARD_SIZES[0].width)}x${String(v.height)}`);
    expect(r.calls.at(-1)).toMatch(/^render \d+$/);
    // The same size again draws nothing new.
    const n = r.calls.length;
    legend.resize(YARD_SIZES[0].width, 2);
    expect(r.calls).toHaveLength(n);
    legend.setPalette({} as YardPalette);
    expect(r.calls.slice(n)).toEqual(["palette", r.calls.at(-1)]);

    legend.choose(3);
    v = ready(legend.view.get());
    expect(v.moment).toBe(3);
    expect(v.spots.some((s) => s.element === "alarm")).toBe(true);
    legend.choose(3);
    legend.choose(9);
    expect(ready(legend.view.get()).moment).toBe(3);

    legend.detach();
    const after = r.calls.length;
    legend.choose(0);
    expect(r.calls).toHaveLength(after);
  });

  it("points at a spot, and finds the first moment that shows an element", async () => {
    const legend = new YardLegend(engine());
    await legend.load();
    legend.resize(YARD_SIZES[2].width, 1);
    const first = ready(legend.view.get()).spots[0];
    legend.select(first?.key ?? null);
    expect(ready(legend.view.get()).selected).toEqual(first);
    legend.select("nothing-here");
    expect(ready(legend.view.get()).selected).toBeNull();
    legend.find("alarm");
    const v = ready(legend.view.get());
    expect(v.moment).toBe(3);
    expect(v.selected?.element).toBe("alarm");
    legend.find("buffer", 2);
    const open = ready(legend.view.get());
    expect(open.moment).toBe(2);
    expect(open.selected?.detail).toMatch(/^Open: /);
    // A moment that does not show the element changes nothing.
    legend.find("alarm", 0);
    expect(ready(legend.view.get()).moment).toBe(2);
    legend.find("buffer");
    expect(ready(legend.view.get()).selected?.detail).toMatch(/^Locked: /);
    // An element no moment shows changes nothing.
    const shownNot = YARD_ELEMENTS.find((e) => !v.shown.has(e));
    if (shownNot !== undefined) {
      const before = ready(legend.view.get()).moment;
      legend.find(shownNot);
      expect(ready(legend.view.get()).moment).toBe(before);
    }
  });

  it("says why when it cannot load, and says nothing once aborted", async () => {
    const failing: SimEngine = Object.assign(engine(), {
      replay: () => Promise.reject(new Error("disk on fire")),
    });
    const legend = new YardLegend(failing);
    await legend.load();
    expect(legend.view.get()).toEqual({ kind: "error", message: "disk on fire" });

    const aborted = new YardLegend(Object.assign(engine(), { replay: () => Promise.reject(new EngineError("aborted", "cancelled")) }));
    await aborted.load();
    expect(aborted.view.get().kind).toBe("loading");

    const abort = new AbortController();
    abort.abort();
    const late = new YardLegend(engine());
    await late.load(abort.signal);
    expect(late.view.get().kind).toBe("loading");

    const none = new YardLegend(Object.assign(engine(), { stories: () => [] }));
    await none.load();
    expect(none.view.get()).toEqual({ kind: "error", message: "No bundled story to draw the yard from." });
  });
});
