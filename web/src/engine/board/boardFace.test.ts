import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { STORIES, storyUrl } from "../../fixtures/catalog.ts";
import { DepartureBoards } from "../payment/board.ts";
import { PaymentModels } from "../payment/models.ts";
import { CheckpointIndex } from "../state/checkpoints.ts";
import { TraceIndex } from "../state/traceIndex.ts";
import { TimelineModel } from "../timeline/model.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import { BoardFace, narrowWidths, wholeRows, wideWidths, type FaceRow } from "./boardFace.ts";
import type { FlapFace } from "./splitFlap.ts";

const story = STORIES.find((s) => s.id === "clean");
if (story === undefined) throw new Error("no clean story");
const d = new BinaryTraceDecoder(new Uint8Array(readFileSync(fileURLToPath(storyUrl(story)))).buffer);
const boards = new DepartureBoards(new PaymentModels({ decoder: d, index: new TraceIndex(d), model: new TimelineModel(d), checkpoints: new CheckpointIndex(d) }));
const board = boards.of(story.focusTxn);
if (board === null) throw new Error("no board");
const last = d.length;
const time = (ns: number) => `${String(ns)} ns`;
const wide = new BoardFace(board, time, wideWidths());
const width = (f: FlapFace) => f.words.flat().length;
const flipping = (r: FaceRow) => [r.time, r.from, r.to, r.message, r.route, r.outcome].filter((f) => f.flips).length;

describe("the departure board's face", () => {
  it("shows the messages that have left, the latest first, with the board's words", () => {
    const car = board.model.cars[3];
    if (car === undefined) throw new Error("no car");
    const rows = wide.rows(car.send, last);
    expect(rows.map((r) => r.index)).toEqual([3, 2, 1, 0]);
    const top = rows[0];
    expect(top?.message.text).toBe(board.rows[3]?.message);
    expect(top?.from.text).toBe(board.rows[3]?.from);
    expect(top?.route.text).toBe(`${board.rows[3]?.from ?? ""} to ${board.rows[3]?.to ?? ""}`);
    expect(top?.time.text).toBe(`${String(car.sendNs)} ns`);
    expect(top?.current).toBe(true);
    expect(top?.send).toBe(car.send);
    expect(top?.end).toBe(car.end);
  });

  it("flips a leaving row in whole, from blanks, and nothing else", () => {
    const car = board.model.cars[3];
    if (car === undefined) throw new Error("no car");
    const rows = wide.rows(car.send, last);
    expect(rows[0]?.flipAt).toBe(car.send);
    const top = rows[0];
    if (top === undefined) throw new Error("no row");
    expect(flipping(top)).toBe(6);
    expect(rows.slice(1).every((r) => r.flipAt === -1 && flipping(r) === 0)).toBe(true);
  });

  it("flips only the outcome of a row whose message ends, from the word it showed before", () => {
    const i = board.model.cars.findIndex((c) => board.model.cars.every((o) => o.send !== c.end));
    const car = board.model.cars[i];
    if (car === undefined) throw new Error("no car");
    const row = wide.rows(car.end, last).find((r) => r.index === i);
    if (row === undefined) throw new Error("no row");
    expect(row.flipAt).toBe(car.end);
    expect(row.ended).toBe(true);
    expect(row.outcome.flips).toBe(true);
    expect(row.outcome.text).toBe(board.status(i, car.end).text);
    const before = board.status(i, car.end - 1).text;
    expect(row.outcome.words.flat().map((c) => c.from ?? "").join("")).not.toBe("");
    expect([row.time, row.from, row.to, row.message].some((f) => f.flips)).toBe(false);
    expect(before).not.toBe(row.outcome.text);
  });

  it("keeps still rows' faces from one event to the next", () => {
    const car = board.model.cars[4];
    if (car === undefined) throw new Error("no car");
    const a = wide.rows(car.send, last).at(-1);
    const b = wide.rows(car.send + 1, last).at(-1);
    expect(a?.message).toBe(b?.message);
    expect(a?.time).toBe(b?.time);
  });

  it("gives every row of a column the same cells, on a desktop and on a phone", () => {
    const seq = board.model.cars.at(-1)?.end ?? 1;
    for (const [widths, outcome] of [[wideWidths(24), 18], [narrowWidths(12), 11]] as const) {
      const rows = new BoardFace(board, time, widths).rows(seq, last);
      expect(rows.length).toBeGreaterThan(1);
      for (const r of rows) {
        expect(width(r.time)).toBe(7);
        expect(width(r.from)).toBe(6);
        expect(width(r.message)).toBe(widths.message.width);
        expect(width(r.route)).toBe(widths.message.width);
        expect(width(r.outcome)).toBe(outcome);
      }
    }
  });

  it("cuts a message longer than its column to an ellipsis cell, and keeps the whole text for its name and tooltip", () => {
    const seq = board.model.cars.at(-1)?.end ?? 1;
    const cells = 16;
    const rows = new BoardFace(board, time, wideWidths(cells)).rows(seq, last);
    const long = rows.find((r) => r.message.text.length > cells);
    if (long === undefined) throw new Error("no long message");
    expect(long.message.cut).toBe(true);
    expect(long.message.words.flat().at(-1)?.ch).toBe("\u2026");
    expect(rows.find((r) => r.message.text.length <= cells)?.message.cut).toBe(false);
  });

  it("gives the message column the cells its measured width has, however few, so a cut ends on a whole cell", () => {
    const seq = board.model.cars.at(-1)?.end ?? 1;
    // A narrow right column at 1366 px holds a dozen cells: a message gets a dozen, not a floor wider than the column.
    for (const widths of [wideWidths(12), narrowWidths(7), wideWidths(3), wideWidths(1)]) {
      const n = widths.message.width;
      for (const r of new BoardFace(board, time, widths).rows(seq, last)) {
        expect(width(r.message)).toBe(n);
        if (r.message.cut) expect(r.message.words.flat().at(-1)?.ch).toBe("\u2026");
      }
    }
    expect([wideWidths(12), narrowWidths(7), wideWidths(3)].map((w) => w.message.width)).toEqual([12, 7, 3]);
    // Never none: at least the ellipsis.
    expect(wideWidths(0).message.width).toBe(1);
  });

  it("sizes the scroll box to its header and whole rows, never a half row at its foot", () => {
    // 500 px for the box, a 33 px header, 28.5 px rows: 16 whole rows.
    expect(wholeRows(500, 33, 28.5)).toBe(33 + 16 * 28.5);
    for (const [room, head, row] of [[500, 33, 28.5], [360, 30, 27], [260, 29.25, 28.75]] as const) {
      const h = wholeRows(room, head, row);
      expect(h).toBeLessThanOrEqual(room);
      expect(room - h).toBeLessThan(row);
      expect(Number.isInteger(Math.round(((h - head) / row) * 1e6) / 1e6)).toBe(true);
    }
    // At least one row, and the room as it is before a row is measured.
    expect(wholeRows(40, 33, 28)).toBe(61);
    expect(wholeRows(500, 33, 0)).toBe(500);
  });

  it("shows nothing before the first message leaves", () => {
    const first = board.model.cars[0]?.send ?? 1;
    expect(wide.rows(first - 1, last)).toEqual([]);
  });
});
