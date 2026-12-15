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
import { carText } from "./traffic.ts";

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
  const car = (trip: number, duplicate: boolean) => ({ name: "Credit", kind: "request" as const, trip, answers: 0, duplicate });
  const reply = (answers: number) => ({ name: "StatusReply", kind: "reply" as const, trip: 7, answers, duplicate: false });
  it("numbers a re-send as its trip, as the yard and the captions do, and marks a duplicate copy", () => {
    expect(rowMessage(car(1, false))).toBe("Credit");
    expect(rowMessage(car(2, false))).toBe("Credit, trip 2");
    expect(rowMessage(car(1, true))).toBe("Credit, duplicate");
    expect(rowMessage(car(3, true))).toBe("Credit, trip 3, duplicate");
  });

  it("names a reply by the trip of the request it answers", () => {
    expect(rowMessage(reply(1))).toBe("StatusReply");
    expect(rowMessage(reply(5))).toBe("StatusReply, answering trip 5");
  });

  it("carries the result a reply brings, so the status says only where the car is", () => {
    expect(rowMessage(reply(5), "CREDITED")).toBe("StatusReply CREDITED, answering trip 5");
    expect(rowMessage(reply(1), "DECLINED (TOMBSTONED)")).toBe("StatusReply DECLINED (TOMBSTONED)");
  });
});

describe("the copies of a send", () => {
  it.each(runs)("are all but one marked duplicate in $id, lost copies included", ({ story, boards }) => {
    const m = boards.of(story.focusTxn)?.model;
    if (m === undefined) throw new Error("no model");
    const bySend = new Map<number, number>();
    for (const c of m.cars) bySend.set(c.send, (bySend.get(c.send) ?? 0) + 1);
    for (const [send, n] of bySend) {
      const copies = m.cars.filter((c) => c.send === send);
      expect(copies.filter((c) => !c.duplicate), `send ${String(send)}`).toHaveLength(1);
      expect(copies.filter((c) => c.duplicate)).toHaveLength(n - 1);
    }
  });

  it("include the caught bug's Credit sent once and lost twice, its second copy marked", () => {
    const bug = runs.find((r) => r.id === "bug");
    const m = bug?.boards.of(bug.story.focusTxn)?.model;
    const twice = m?.cars.filter((c) => c.name === "Credit" && c.lost && m.cars.filter((x) => x.send === c.send).length === 2) ?? [];
    expect(twice.length).toBeGreaterThanOrEqual(2);
    expect(twice.filter((c) => c.duplicate).length).toBe(twice.length / 2);
  });

  it("answer the trip of their request: every reply's trip is one its request made", () => {
    for (const { story, boards } of runs) {
      const m = boards.of(story.focusTxn)?.model;
      for (const c of m?.cars ?? []) {
        if (c.kind !== "reply" || c.answers === 0) continue;
        const asked = m?.cars.filter((r) => r.kind === "request" && r.to === c.from && r.from === c.to && r.trip === c.answers && r.end < c.send);
        expect(asked?.length, `${story.id} ${c.name} event ${String(c.send)}`).toBeGreaterThan(0);
      }
    }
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
      expect(r.message).toBe(rowMessage(r.car, carText(r.car).outcome));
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
          expect(s.text).toBe(at.phase === "held" ? (car.reordered ? "reordered" : "delayed") : "on the line");
        } else if (car.lost) {
          expect(s).toEqual({ text: "lost" });
        } else if (car.refused) {
          expect(s.text).toBe("refused, tombstone");
        } else if (car.ignored) {
          expect(s.text).toMatch(/ignored$/);
        } else if (car.outcome !== null) {
          // The result is the message's; the status says the car was delivered.
          expect(s.text).toMatch(/^delivered/);
          expect(board.rows[i]?.message).toContain(car.outcome);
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
