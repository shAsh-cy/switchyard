import { EventKind, FlagDelayed, FlagDuplicate, FlagReordered, MsgKind, NodeID } from "../../gen/constants.ts";
import type { TraceDecoder } from "../trace/decoder.ts";
import { accountBank, nodeName } from "../model/ids.ts";
import { lowerBound } from "../state/traceIndex.ts";

export const FlightStatus = {
  Delivered: 0,
  Dropped: 1,
  Duplicate: 2,
  Delayed: 3,
  /** Sent, and the trace ended before delivery or drop. */
  Undelivered: 4,
} as const;
export type FlightStatus = (typeof FlightStatus)[keyof typeof FlightStatus];

export interface Band {
  readonly node: number;
  readonly peer: number;
  readonly start: number;
  /** Seq that ends the band, or length + 1 when it never ends. */
  readonly end: number;
  readonly flags: number;
}

export interface Lane {
  readonly nodes: readonly number[];
  readonly label: string;
  readonly role: string;
}

/** Flights longer than this many events are culled from a separate list. */
const LONG_FLIGHT = 256;

/**
 * Precomputed geometry-free structure of a trace for the timeline: message
 * flights (send to delivery or drop), crash bands, and partitions. Built in
 * one pass; queries for a visible window are O(log n + visible).
 */
export class TimelineModel {
  readonly decoder: TraceDecoder;
  readonly length: number;
  /** Flights sorted by send seq. */
  readonly flightSend: Int32Array;
  readonly flightEnd: Int32Array;
  readonly flightStatus: Uint8Array;
  private readonly longFlights: Int32Array;
  readonly crashes: readonly Band[];
  readonly partitions: readonly Band[];
  readonly bankCount: number;

  constructor(d: TraceDecoder) {
    this.decoder = d;
    this.length = d.length;
    this.bankCount = d.header.bankCount;
    const sends: number[] = [];
    const ends: number[] = [];
    const status: number[] = [];
    const outcomes = new Map<number, number>();
    const crashes: Band[] = [];
    const partitions: Band[] = [];
    const openCrash = new Map<number, number>();
    const openPartition = new Map<string, { start: number; flags: number }>();
    for (let s = 1; s <= d.length; s++) {
      const kind = d.kind(s);
      if (kind === EventKind.EvDeliver || kind === EventKind.EvDrop) {
        const send = d.causeSeq(s);
        if (send >= 1 && d.kind(send) === EventKind.EvSend) {
          sends.push(send);
          ends.push(s);
          status.push(flightStatusOf(kind, d.flags(s)));
          outcomes.set(send, (outcomes.get(send) ?? 0) + 1);
        }
      } else if (kind === EventKind.EvCrash) {
        openCrash.set(d.node(s), s);
      } else if (kind === EventKind.EvRestart) {
        const start = openCrash.get(d.node(s));
        if (start !== undefined) {
          crashes.push({ node: d.node(s), peer: 0, start, end: s, flags: d.flags(start) });
          openCrash.delete(d.node(s));
        }
      } else if (kind === EventKind.EvPartition) {
        openPartition.set(`${d.node(s)}>${d.peer(s)}`, { start: s, flags: d.flags(s) });
      } else if (kind === EventKind.EvHeal) {
        const key = `${d.node(s)}>${d.peer(s)}`;
        const open = openPartition.get(key);
        if (open !== undefined) {
          partitions.push({ node: d.node(s), peer: d.peer(s), start: open.start, end: s, flags: open.flags });
          openPartition.delete(key);
        }
      }
    }
    for (let s = 1; s <= d.length; s++) {
      if (d.kind(s) === EventKind.EvSend && !outcomes.has(s)) {
        sends.push(s);
        ends.push(d.length + 1);
        status.push(FlightStatus.Undelivered);
      }
    }
    for (const [node, start] of openCrash) {
      crashes.push({ node, peer: 0, start, end: d.length + 1, flags: d.flags(start) });
    }
    for (const [key, open] of openPartition) {
      const [from, to] = key.split(">").map(Number);
      partitions.push({ node: from ?? 0, peer: to ?? 0, start: open.start, end: d.length + 1, flags: open.flags });
    }
    const order = sends.map((_, i) => i).sort((a, b) => (sends[a] ?? 0) - (sends[b] ?? 0) || (ends[a] ?? 0) - (ends[b] ?? 0));
    this.flightSend = Int32Array.from(order, (i) => sends[i] ?? 0);
    this.flightEnd = Int32Array.from(order, (i) => ends[i] ?? 0);
    this.flightStatus = Uint8Array.from(order, (i) => status[i] ?? 0);
    const long: number[] = [];
    for (let i = 0; i < this.flightSend.length; i++) {
      if ((this.flightEnd[i] ?? 0) - (this.flightSend[i] ?? 0) > LONG_FLIGHT) long.push(i);
    }
    this.longFlights = Int32Array.from(long);
    this.crashes = crashes;
    this.partitions = partitions;
  }

  get flightCount(): number {
    return this.flightSend.length;
  }

  /** Calls fn with the index of every flight that overlaps [from, to]. */
  forEachFlight(from: number, to: number, fn: (i: number) => void): void {
    const start = lowerBound(this.flightSend, from - LONG_FLIGHT);
    for (let i = start; i < this.flightSend.length; i++) {
      const s = this.flightSend[i] ?? 0;
      if (s > to) break;
      const e = this.flightEnd[i] ?? 0;
      if (e - s > LONG_FLIGHT || e < from) continue;
      fn(i);
    }
    for (const i of this.longFlights) {
      const s = this.flightSend[i] ?? 0;
      const e = this.flightEnd[i] ?? 0;
      if (s <= to && e >= from) fn(i);
    }
  }

  /**
   * Lanes for a payment's path: PSP, switch, remitter, beneficiary. Without a
   * known path every bank gets a lane.
   */
  lanesFor(txn: bigint | null): Lane[] {
    const path = txn === null ? null : this.pathOf(txn);
    const lanes: Lane[] = [
      { nodes: [NodeID.NodePSP], label: "psp", role: "payer PSP" },
      { nodes: [NodeID.NodeSwitch], label: "switch", role: "switch" },
    ];
    if (path === null) {
      for (let i = 0; i < this.bankCount; i++) {
        const node = NodeID.FirstBank + i;
        lanes.push({ nodes: [node], label: nodeName(node), role: "bank" });
      }
      return lanes;
    }
    if (path.remitter === path.beneficiary) {
      lanes.push({ nodes: [path.remitter], label: nodeName(path.remitter), role: "remitter and beneficiary" });
    } else {
      lanes.push({ nodes: [path.remitter], label: nodeName(path.remitter), role: "remitter" });
      lanes.push({ nodes: [path.beneficiary], label: nodeName(path.beneficiary), role: "beneficiary" });
    }
    return lanes;
  }

  /** Remitter and beneficiary from the payment's Pay message, if recorded. */
  pathOf(txn: bigint): { remitter: number; beneficiary: number } | null {
    if (this.paths === null) {
      this.paths = new Map();
      const d = this.decoder;
      for (let s = 1; s <= d.length; s++) {
        if (d.kind(s) === EventKind.EvSend && d.msg(s) === MsgKind.MsgPay && !this.paths.has(d.txn(s))) {
          this.paths.set(d.txn(s), { remitter: accountBank(d.account(s)), beneficiary: accountBank(d.account2(s)) });
        }
      }
    }
    return this.paths.get(txn) ?? null;
  }

  private paths: Map<bigint, { remitter: number; beneficiary: number }> | null = null;
}

function flightStatusOf(kind: number, flags: number): FlightStatus {
  if (kind === EventKind.EvDrop) return FlightStatus.Dropped;
  if ((flags & FlagDuplicate) !== 0) return FlightStatus.Duplicate;
  if ((flags & (FlagDelayed | FlagReordered)) !== 0) return FlightStatus.Delayed;
  return FlightStatus.Delivered;
}
