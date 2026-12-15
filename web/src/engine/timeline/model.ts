import { EventKind, FlagDelayed, FlagDuplicate, FlagReordered, MsgKind, NodeID } from "../../gen/constants.ts";
import type { TraceDecoder } from "../trace/decoder.ts";
import { accountBank, nodeName } from "../model/ids.ts";
import { lowerBound, upperBound } from "../state/traceIndex.ts";

const EMPTY = new Int32Array(0);

export const FlightStatus = {
  Delivered: 0,
  Dropped: 1,
  Duplicate: 2,
  /** Held on the network: delivered late (FlagDelayed), or after a message sent later on its link (FlagReordered, isReordered). */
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

/** The client's lane, which the train graph draws above the node lanes whatever the payment. */
export const CLIENT_LANE = { label: "client", role: "payer app" } as const;

/**
 * The train graph's accessible name: the payment it follows, every lane it draws (the client's first, then `lanes`),
 * and the playhead's event.
 */
export function graphLabel(txn: bigint | null, lanes: readonly Lane[], seq: number): string {
  const names = [CLIENT_LANE, ...lanes].map((l) => (l.role === "" ? l.label : `${l.label} (${l.role})`));
  return `Train graph of ${txn === null ? "every payment" : `payment ${txn.toString()}`} over virtual time, with lanes ${names.join(", ")}. Playhead at event ${String(seq)}.`;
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
  /** Virtual time of each event, index seq - 1, for the time axis. */
  readonly times: Float64Array;
  private byTxn: Map<bigint, Int32Array> | null = null;
  /** Each flight's payment as a number (paymentOf), or -1 for a message of no payment; built with byTxn. */
  private payment: Int32Array = EMPTY;
  private ordinals = new Map<bigint, number>();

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
    this.times = new Float64Array(d.length);
    for (let s = 1; s <= d.length; s++) {
      this.times[s - 1] = d.timeNs(s);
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

  /** Time of the first and the last event. */
  get startNs(): number {
    return this.times[0] ?? 0;
  }

  get endNs(): number {
    return this.times[this.length - 1] ?? 0;
  }

  /** Virtual time of event seq; seq 0 is the start and seqs past the end are the end. */
  timeOf(seq: number): number {
    if (seq <= 1) return this.startNs;
    if (seq >= this.length) return this.endNs;
    return this.times[seq - 1] ?? 0;
  }

  /** The first seq whose time is at least t, or length + 1 when none is. */
  firstAtOrAfter(t: number): number {
    return lowerBound(this.times, t) + 1;
  }

  /** The last seq whose time is at most t, or 0 when none is. */
  lastAtOrBefore(t: number): number {
    return upperBound(this.times, t);
  }

  /**
   * Virtual time of the playhead on event `seq`: that event's own time,
   * whatever is selected, so the playhead's line, its time label, and the
   * messages in flight all read one time. A fraction of an event counts as
   * the event it is on.
   */
  timeAt(seq: number): number {
    return this.timeOf(Math.floor(seq));
  }

  /** Indices of the flights whose message names txn, in send order. */
  flightsOf(txn: bigint): Int32Array {
    return this.payments().get(txn) ?? EMPTY;
  }

  /**
   * The payment of flight `i` as a number from 0 (paymentNumber), or -1 for a message of no payment: a view that
   * sorts every message in its window by payment compares numbers, with no txn read from the trace per message.
   */
  paymentOf(flight: number): number {
    this.payments();
    return this.payment[flight] ?? -1;
  }

  /** The number paymentOf gives the flights of payment `txn`, or -1 when no message names it. */
  paymentNumber(txn: bigint): number {
    this.payments();
    return this.ordinals.get(txn) ?? -1;
  }

  /** How many payments have messages: paymentOf is below it. */
  get paymentCount(): number {
    this.payments();
    return this.ordinals.size;
  }

  private payments(): Map<bigint, Int32Array> {
    if (this.byTxn === null) {
      const lists = new Map<bigint, number[]>();
      this.payment = new Int32Array(this.flightSend.length).fill(-1);
      for (let i = 0; i < this.flightSend.length; i++) {
        const t = this.decoder.txn(this.flightSend[i] ?? 1);
        if (t === 0n) continue;
        let l = lists.get(t);
        if (l === undefined) {
          l = [];
          lists.set(t, l);
          this.ordinals.set(t, this.ordinals.size);
        }
        this.payment[i] = this.ordinals.get(t) ?? -1;
        l.push(i);
      }
      this.byTxn = new Map([...lists].map(([t, l]) => [t, Int32Array.from(l)]));
    }
    return this.byTxn;
  }

  /**
   * Whether a held message (FlightStatus.Delayed) arrived after a message sent later on its link: the train graph
   * calls it reordered, as the payment's model does (Car.reordered), and every other held message delayed.
   */
  isReordered(flight: number): boolean {
    const end = this.flightEnd[flight] ?? 0;
    return this.flightStatus[flight] === FlightStatus.Delayed && end <= this.length && (this.decoder.flags(end) & FlagReordered) !== 0;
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
   * Lanes for a payment's path: PSP, switch, then its banks in bank order,
   * so a bank keeps its place whichever side of a payment it is on; the
   * role says which. Without a known path every bank gets a lane. The switch
   * has no role: its name says it.
   */
  lanesFor(txn: bigint | null): Lane[] {
    const path = txn === null ? null : this.pathOf(txn);
    const lanes: Lane[] = [
      { nodes: [NodeID.NodePSP], label: "psp", role: "payer PSP" },
      { nodes: [NodeID.NodeSwitch], label: "switch", role: "" },
    ];
    if (path === null) {
      for (let i = 0; i < this.bankCount; i++) {
        const node = NodeID.FirstBank + i;
        lanes.push({ nodes: [node], label: nodeName(node), role: "bank" });
      }
      return lanes;
    }
    if (path.remitter === path.beneficiary) {
      lanes.push({ nodes: [path.remitter], label: nodeName(path.remitter), role: "payer and payee bank" });
      return lanes;
    }
    const banks = [
      { node: path.remitter, role: "payer bank" },
      { node: path.beneficiary, role: "payee bank" },
    ].sort((a, b) => a.node - b.node);
    for (const b of banks) lanes.push({ nodes: [b.node], label: nodeName(b.node), role: b.role });
    return lanes;
  }


  /**
   * Lanes for a payment drawn over all traffic: its own lanes first, then a
   * lane for every other bank, so other payments' messages to those banks
   * have somewhere to land.
   */
  lanesWithOthers(txn: bigint | null): Lane[] {
    const lanes = this.lanesFor(txn);
    const shown = new Set(lanes.flatMap((l) => l.nodes));
    for (let i = 0; i < this.bankCount; i++) {
      const node = NodeID.FirstBank + i;
      if (!shown.has(node)) lanes.push({ nodes: [node], label: nodeName(node), role: "other payments" });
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
