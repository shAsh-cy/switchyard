import type { DepartureBoard } from "../payment/board.ts";
import { SplitFlap, type FlapFace, type FlapFit } from "./splitFlap.ts";

/** How each column's faces fit it (FlapFit). */
export interface BoardWidths {
  readonly time: FlapFit;
  readonly station: FlapFit;
  readonly message: FlapFit;
  readonly outcome: FlapFit;
}

const fit = (width: number): FlapFit => ({ width });

/**
 * The message column's cells before the board has measured its column. Measured, the column holds as many as its
 * rendered width has room for, and at least one, the ellipsis, so a cut message ends on a whole cell inside it.
 */
export const MESSAGE_CELLS = 40;
const MIN_MESSAGE_CELLS = 1;

/**
 * The cells of every column, so each row is one line: every station is drawn this wide ("switch", "client",
 * "bank10"), every time this wide ("0.055 s"), every outcome as wide as the longest ("duplicate, ignored"), and every
 * message as wide as the column has room for (`message`, measured by the view), a longer one cut to an ellipsis cell.
 */
export function wideWidths(message: number = MESSAGE_CELLS): BoardWidths {
  return { time: fit(7), station: fit(6), message: fit(Math.max(MIN_MESSAGE_CELLS, message)), outcome: fit(18) };
}

/**
 * On a phone the stations go on a line of their own under the message, as wide as the message, and the outcome is as
 * wide as its common words and a blank ("on the line", "delivered"), so the row fits 360 px; a longer one is cut to an ellipsis cell.
 */
export function narrowWidths(message: number = MESSAGE_CELLS): BoardWidths {
  const m = fit(Math.max(MIN_MESSAGE_CELLS, message));
  return { time: fit(7), station: fit(6), message: m, outcome: fit(11) };
}

/**
 * The height of the board's scroll box that shows whole rows: its header (`head`, the column names, which stay at its
 * top as it scrolls), then as many rows of height `row` as fit in `room`, and at least one, so no row shows cut in
 * half at its foot.
 */
export function wholeRows(room: number, head: number, row: number): number {
  if (row <= 0) return room;
  return head + Math.max(1, Math.floor((room - head) / row)) * row;
}

/** One row of the board at an event: its faces and how the playhead stands to it. */
export interface FaceRow {
  /** The row's place on the board, in send order. */
  readonly index: number;
  /** The car's id: stable while it travels. */
  readonly id: number;
  /** The events that sent and ended the message. */
  readonly send: number;
  readonly end: number;
  readonly time: FlapFace;
  readonly from: FlapFace;
  readonly to: FlapFace;
  readonly message: FlapFace;
  /** "switch to bank2": the stations on one face, for a phone, where they go under the message. */
  readonly route: FlapFace;
  readonly outcome: FlapFace;
  /** Whether the message has reached its end by the event: its outcome then leads to that event. */
  readonly ended: boolean;
  /** Whether the row is the one the board moved last. */
  readonly current: boolean;
  /** The event at which the row flips, or -1: a row flips only at the event that sends or ends its message. */
  readonly flipAt: number;
}

/**
 * The departure board's face at an event: the rows of the messages that have
 * left, the latest first, each laid out in split-flap cells. Only the row that
 * changes at the event flips: a message leaving flips its whole row in from
 * blanks, and one reaching its end flips its outcome from the word before.
 */
export class BoardFace {
  private readonly board: DepartureBoard;
  private readonly time: (ns: number) => string;
  private readonly widths: BoardWidths;
  private readonly flap = new SplitFlap();

  constructor(board: DepartureBoard, time: (ns: number) => string, widths: BoardWidths) {
    this.board = board;
    this.time = time;
    this.widths = widths;
  }

  /** The rows shown at event `seq`, the latest first; `last` is the run's last event. */
  rows(seq: number, last: number): FaceRow[] {
    const current = this.board.current(seq);
    const out: FaceRow[] = [];
    for (let i = this.board.shown(seq) - 1; i >= 0; i--) {
      const r = this.row(i, seq, last, current);
      if (r !== null) out.push(r);
    }
    return out;
  }

  private row(i: number, seq: number, last: number, current: number): FaceRow | null {
    const r = this.board.rows[i];
    if (r === undefined) return null;
    const { car } = r;
    const w = this.widths;
    const left = car.send === seq;
    const arrived = !left && car.end === seq;
    // A leaving row flips in from blanks; an arriving one flips its outcome from the word it showed before.
    const fresh = left ? "" : null;
    const outcome = this.board.status(i, seq).text;
    const before = arrived ? this.board.status(i, seq - 1).text : fresh;
    return {
      index: i,
      id: car.id,
      send: car.send,
      end: car.end,
      time: this.flap.face(this.time(car.sendNs), w.time, fresh),
      from: this.flap.face(r.from, w.station, fresh),
      to: this.flap.face(r.to, w.station, fresh),
      message: this.flap.face(r.message, w.message, fresh),
      route: this.flap.face(`${r.from} to ${r.to}`, w.message, fresh),
      outcome: this.flap.face(outcome, w.outcome, before),
      ended: car.end <= Math.min(seq, last),
      current: i === current,
      flipAt: left || arrived ? seq : -1,
    };
  }
}
