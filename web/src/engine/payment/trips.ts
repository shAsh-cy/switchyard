import { EventKind } from "../../gen/constants.ts";
import { upperBound } from "../state/traceIndex.ts";
import type { TraceDecoder } from "../trace/decoder.ts";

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

  /** The send of the copy before the one at `s`, or undefined for a first send. */
  previous(s: number): number | undefined {
    const list = this.copies.get(this.key(s));
    return list === undefined ? undefined : list[upperBound(list, s) - 2];
  }
}
