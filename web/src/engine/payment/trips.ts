import { EventKind } from "../../gen/constants.ts";
import { upperBound } from "../state/traceIndex.ts";
import type { TraceDecoder } from "../trace/decoder.ts";
import type { Car } from "./types.ts";

/**
 * How every view names a retry (the yard's cars, the departure board, the captions): a trip is one round of a request
 * and its answer, so "trip 3" is the third send of a request and "answering trip 3" the reply to that send; null for
 * a first trip.
 */
export function tripText(c: Pick<Car, "kind" | "trip" | "answers">): string | null {
  const n = c.kind === "reply" ? c.answers : c.trip;
  if (n <= 1) return null;
  return c.kind === "reply" ? `answering trip ${String(n)}` : `trip ${String(n)}`;
}

/**
 * Counts the copies of each message a node sends: a re-send carries the
 * same message id (docs/PROTOCOL.md section 3), so the copies of one
 * message from one sender are its trips, 1 for the first send.
 */
export class SendTrips {
  private readonly d: TraceDecoder;
  /** Sends per (sender, msg id, kind), in seq order. */
  private readonly copies = new Map<string, number[]>();

  constructor(d: TraceDecoder, events: readonly number[]) {
    this.d = d;
    for (const s of events) {
      if (d.kind(s) !== EventKind.EvSend) continue;
      const key = this.key(s);
      const list = this.copies.get(key);
      if (list === undefined) this.copies.set(key, [s]);
      else list.push(s);
    }
  }

  private key(s: number): string {
    const d = this.d;
    return `${d.node(s)}:${d.msgId(s).toString()}:${d.msg(s)}`;
  }

  /** 1 for the first send of a message, 2 for its first re-send, and so on. */
  trip(s: number): number {
    const list = this.copies.get(this.key(s));
    return list === undefined ? 1 : upperBound(list, s);
  }

  /** The trip of the request a reply sent at `s` answers: the request copy whose delivery caused it; 0 when none. */
  answers(s: number): number {
    const d = this.d;
    const deliver = d.causeSeq(s);
    if (deliver < 1 || d.kind(deliver) !== EventKind.EvDeliver) return 0;
    const request = d.causeSeq(deliver);
    return request >= 1 && d.kind(request) === EventKind.EvSend ? this.trip(request) : 0;
  }

  /** The send of the copy before the one at `s`, or undefined for a first send. */
  previous(s: number): number | undefined {
    const list = this.copies.get(this.key(s));
    return list === undefined ? undefined : list[upperBound(list, s) - 2];
  }
}
