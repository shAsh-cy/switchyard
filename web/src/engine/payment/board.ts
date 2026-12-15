import { upperBound } from "../state/traceIndex.ts";
import type { PaymentModel } from "./model.ts";
import type { PaymentModels } from "./models.ts";
import { carText } from "./traffic.ts";
import { tripText } from "./trips.ts";
import type { Car, CarPhase } from "./types.ts";

/**
 * The departure board of a payment: one row per car of its shared model, in
 * send order, as a station's board lists trains. A row appears when its car
 * leaves (PaymentModel.departed) and its status follows the car through the
 * model's frames: on the line, delayed or reordered, then its arrival's outcome or its loss.
 */

/**
 * A row's status: the words on the board. They are written in plain text: the signal colours belong to the yard's
 * signals, points, buffer stops, and alarm, not to the words of a board.
 */
export interface BoardStatus {
  /** Where the car is, never what it says: "on the line", "delayed", "lost", "delivered". */
  readonly text: string;
}

/** What a row shows of its car that does not change while it travels. */
export interface BoardRow {
  readonly car: Car;
  /** Station names: "psp", "switch", "bank2", "client". */
  readonly from: string;
  readonly to: string;
  /**
   * "Credit", "Credit, trip 2" for a re-send and "CreditReply CREDITED, answering trip 2" for the reply to it with the
   * result it carries, ", duplicate" for a copy the network made.
   */
  readonly message: string;
}

const ON_THE_LINE: BoardStatus = { text: "on the line" };
/** A car the network holds for a later delivery: delayed, the word every view uses, unless later cars pass it. */
const DELAYED: BoardStatus = { text: "delayed" };
/** A car held while a car sent after it on its link overtakes it: reordered, the word every view uses (Car.reordered). */
const REORDERED: BoardStatus = { text: "reordered" };

/** A car's status once it has reached its end: lost, refused, ignored, or delivered. The result is the message's. */
function arrival(c: Car): BoardStatus {
  if (c.lost) return { text: "lost" };
  if (c.refused) return { text: "refused, tombstone" };
  if (c.ignored) return { text: c.duplicate ? "duplicate, ignored" : "ignored" };
  return { text: c.duplicate ? "delivered twice" : "delivered" };
}

/**
 * A row's message: its name with the result a reply carries ("CreditReply CREDITED"), which trip it is (tripText),
 * and whether the network copied it.
 */
export function rowMessage(c: Pick<Car, "name" | "kind" | "trip" | "answers" | "duplicate">, outcome: string | null = null): string {
  const trip = tripText(c);
  return `${c.name}${outcome === null ? "" : ` ${outcome}`}${trip === null ? "" : `, ${trip}`}${c.duplicate ? ", duplicate" : ""}`;
}

function transit(c: Car, phase: CarPhase): BoardStatus {
  if (phase !== "held") return ON_THE_LINE;
  return c.reordered ? REORDERED : DELAYED;
}

export class DepartureBoard {
  readonly model: PaymentModel;
  /** One per car of the model, in the same order. */
  readonly rows: readonly BoardRow[];
  private readonly arrivals: readonly BoardStatus[];
  /** The board's moves in event order: each car's send and its end, as the event and the row. */
  private readonly moveSeqs: Int32Array;
  private readonly moveRows: Int32Array;

  constructor(model: PaymentModel) {
    this.model = model;
    const name = (node: number) => model.station(node)?.name ?? String(node);
    this.rows = model.cars.map((car) => ({ car, from: name(car.from), to: name(car.to), message: rowMessage(car, carText(car).outcome) }));
    this.arrivals = model.cars.map(arrival);
    const moves = model.cars.flatMap((c) => [
      [c.send, c.id],
      [c.end, c.id],
    ]);
    moves.sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0) || (a[1] ?? 0) - (b[1] ?? 0));
    this.moveSeqs = Int32Array.from(moves, (m) => m[0] ?? 0);
    this.moveRows = Int32Array.from(moves, (m) => m[1] ?? 0);
  }

  /** How many rows the board shows at event `seq`: the cars that have left by then. */
  shown(seq: number): number {
    return this.model.departed(seq);
  }

  /** Row `i`'s status at event `seq`, from the model's frame there. Allocates nothing. */
  status(i: number, seq: number): BoardStatus {
    const car = this.model.cars[i];
    if (car === undefined) return ON_THE_LINE;
    for (const at of this.model.frameAt(seq).cars) {
      if (at.car !== car) continue;
      return at.phase === "running" || at.phase === "held" ? transit(car, at.phase) : (this.arrivals[i] ?? ON_THE_LINE);
    }
    return seq >= car.end ? (this.arrivals[i] ?? ON_THE_LINE) : ON_THE_LINE;
  }

  /** The row of the board's last move at or before event `seq` (a car leaving or reaching its end), or -1 before any. */
  current(seq: number): number {
    const k = upperBound(this.moveSeqs, seq) - 1;
    return k < 0 ? -1 : (this.moveRows[k] ?? -1);
  }

  /** Whether row `i` changes at event `seq`: its car leaves or reaches its end there. Only such a row flaps. */
  changed(i: number, seq: number): boolean {
    const car = this.model.cars[i];
    return car !== undefined && (car.send === seq || car.end === seq);
  }
}

/** The departure boards of a run's payments, each built the first time a view asks for it, from the shared model. */
export class DepartureBoards {
  private readonly models: Pick<PaymentModels, "of">;
  private readonly built = new Map<bigint, DepartureBoard | null>();

  constructor(models: Pick<PaymentModels, "of">) {
    this.models = models;
  }

  /** The board of payment `txn`, or null without a payment or a model of it. */
  of(txn: bigint | null): DepartureBoard | null {
    if (txn === null) return null;
    let b = this.built.get(txn);
    if (b === undefined) {
      const m = this.models.of(txn);
      b = m === null ? null : new DepartureBoard(m);
      this.built.set(txn, b);
    }
    return b;
  }
}
