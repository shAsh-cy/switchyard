import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { STORIES, storyUrl, type StoryInfo } from "../../fixtures/catalog.ts";
import { CheckpointIndex } from "../state/checkpoints.ts";
import { TraceIndex } from "../state/traceIndex.ts";
import { TimelineModel } from "../timeline/model.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import { DepartureBoards, rowMessage } from "./board.ts";
import type { PaymentSources } from "./model.ts";
import { PaymentModels } from "./models.ts";
import { outcomeAspect } from "./messageText.ts";

// The departure board of every bundled story follows its payment model: a row per car that has left, its status
// from the car's place in the model's frame, and only the rows that change at an event flap.

function sources(story: StoryInfo): PaymentSources {
  const d = new BinaryTraceDecoder(new Uint8Array(readFileSync(fileURLToPath(storyUrl(story)))).buffer);
  return { decoder: d, index: new TraceIndex(d), model: new TimelineModel(d), checkpoints: new CheckpointIndex(d) };
}

const runs = STORIES.map((story) => {
  const src = sources(story);
  const boards = new DepartureBoards(new PaymentModels(src));
  return { id: story.id, story, src, boards };
});

describe("a board row's message", () => {
  const car = (trip: number, duplicate: boolean) => ({ name: "Credit", trip, duplicate });
  it("numbers a re-send and marks a duplicate copy", () => {
    expect(rowMessage(car(1, false))).toBe("Credit");
    expect(rowMessage(car(2, false))).toBe("Credit, send 2");
    expect(rowMessage(car(1, true))).toBe("Credit, duplicate");
    expect(rowMessage(car(3, true))).toBe("Credit, send 3, duplicate");
  });
});

describe.each(runs)("the departure board of $id", ({ story, src, boards }) => {
  const board = boards.of(story.focusTxn);
  if (board === null) throw new Error("no board");
  const m = board.model;
  const last = src.decoder.length;

  it("is built once per payment, and not without one", () => {
    expect(boards.of(story.focusTxn)).toBe(board);
    expect(boards.of(null)).toBeNull();
    expect(boards.of(987_654_321n)).toBeNull();
  });

  it("has a row per car, named by its stations, a re-send numbered", () => {
    expect(board.rows.map((r) => r.car)).toEqual(m.cars);
    for (const r of board.rows) {
      expect(r.from).toBe(m.station(r.car.from)?.name);
      expect(r.to).toBe(m.station(r.car.to)?.name);
      expect(r.message).toBe(rowMessage(r.car));
    }
  });

  it("shows the cars that have left, each on the line, held, or arrived as the model's frame has it", () => {
    for (let seq = 0; seq <= last; seq++) {
      const shown = board.shown(seq);
      expect(shown).toBe(m.departed(seq));
      for (let i = 0; i < shown; i++) {
        const car = m.cars[i];
        if (car === undefined) throw new Error("no car");
        const s = board.status(i, seq);
        const at = m.frameAt(seq).cars.find((c) => c.car === car);
        if (seq < car.end && at !== undefined) {
          expect(s.text).toBe(at.phase === "held" ? (car.reordered ? "reordered" : "held") : "on the line");
          expect(s.aspect).toBe("caution");
        } else if (car.lost) {
          expect(s).toEqual({ text: "lost", aspect: "danger" });
        } else if (car.refused) {
          expect(s.aspect).toBe("reversed");
        } else if (car.ignored) {
          expect(s.text).toMatch(/ignored$/);
        } else if (car.outcome !== null) {
          expect(s.text.startsWith(car.outcome)).toBe(true);
          expect(s.aspect).toBe(outcomeAspect(car.outcome));
        } else {
          expect(s.text).toMatch(/^delivered/);
        }
      }
    }
  });

  it("marks the row of the last car to leave or arrive, and flaps only the rows that change", () => {
    expect(board.current(0)).toBe(-1);
    for (let seq = 1; seq <= last; seq++) {
      const cur = board.current(seq);
      const moved = m.cars.filter((c) => c.send <= seq || c.end <= seq);
      if (moved.length === 0) {
        expect(cur).toBe(-1);
        continue;
      }
      const latest = Math.max(...moved.map((c) => (c.end <= seq ? c.end : c.send)));
      const car = m.cars[cur];
      expect(car?.send === latest || car?.end === latest).toBe(true);
      for (let i = 0; i < m.cars.length; i++) expect(board.changed(i, seq)).toBe(m.cars[i]?.send === seq || m.cars[i]?.end === seq);
    }
  });

  it("answers rows it does not have without failing", () => {
    expect(board.status(m.cars.length, last).text).toBe("on the line");
    expect(board.changed(m.cars.length, last)).toBe(false);
  });
});
