import { EventKind, MsgKind } from "../../gen/constants.ts";
import type { TraceDecoder } from "../trace/decoder.ts";

/** First index in sorted `a` whose value is greater than `v`. */
export function upperBound(a: ArrayLike<number>, v: number): number {
  return upperBoundBy(a, v, (x) => x);
}

/** First index in `a`, sorted by `key`, whose key is greater than `v`. */
export function upperBoundBy<T>(a: ArrayLike<T>, v: number, key: (x: T) => number): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const x = a[mid];
    if (x !== undefined && key(x) <= v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** First index in sorted `a` whose value is greater than or equal to `v`. */
export function lowerBound(a: ArrayLike<number>, v: number): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((a[mid] ?? 0) < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export interface PaymentSummary {
  readonly txn: bigint;
  readonly first: number;
  readonly events: number;
  readonly violated: boolean;
}

/**
 * Lookup tables built in one pass over a trace: the events of each
 * transaction, violation positions, and the causal chain of any event.
 */
export class TraceIndex {
  readonly decoder: TraceDecoder;
  readonly violations: readonly number[];
  private readonly byTxn = new Map<bigint, number[]>();

  constructor(d: TraceDecoder) {
    this.decoder = d;
    const violations: number[] = [];
    for (let s = 1; s <= d.length; s++) {
      const kind = d.kind(s);
      if (kind === EventKind.EvViolation) violations.push(s);
      const txn = d.txn(s);
      if (txn === 0n || isClientRequest(d, s)) continue;
      let list = this.byTxn.get(txn);
      if (list === undefined) {
        list = [];
        this.byTxn.set(txn, list);
      }
      list.push(s);
    }
    this.violations = violations;
  }

  /** Sequence numbers of every event that names this transaction, ascending. */
  eventsOf(txn: bigint): readonly number[] {
    return this.byTxn.get(txn) ?? [];
  }

  payments(): PaymentSummary[] {
    const violated = new Set(this.violations.map((v) => this.decoder.txn(v)));
    return [...this.byTxn.entries()]
      .map(([txn, list]) => ({ txn, first: list[0] ?? 0, events: list.length, violated: violated.has(txn) }))
      .sort((a, b) => a.first - b.first);
  }

  /** The next (dir 1) or previous (dir -1) event of txn relative to seq, or null. */
  neighbour(txn: bigint, seq: number, dir: 1 | -1): number | null {
    const list = this.eventsOf(txn);
    if (dir === 1) {
      return list[upperBound(list, seq)] ?? null;
    }
    return list[lowerBound(list, seq) - 1] ?? null;
  }

  /** The event and its causal ancestors back to the root, newest first. */
  causalChain(seq: number): number[] {
    const chain: number[] = [];
    let s = seq;
    while (s >= 1 && s <= this.decoder.length && chain.length < this.decoder.length) {
      chain.push(s);
      const c = this.decoder.causeSeq(s);
      if (c >= s) break;
      s = c;
    }
    return chain;
  }

  /**
   * The events that join a set of steps (a freeze-frame's): each step's
   * causal chain back to the earliest step, so every message between two
   * steps is part of the set even when the steps cite events off one chain.
   */
  linkingChain(steps: readonly number[]): Set<number> {
    const first = Math.min(...steps);
    const out = new Set<number>();
    for (const s of steps) {
      for (const c of this.causalChain(s)) {
        if (c < first || out.has(c)) break;
        out.add(c);
      }
    }
    return out;
  }

  /** The violation at or after `seq` that playback would stop on, or null. */
  violationIn(fromExclusive: number, toInclusive: number): number | null {
    const v = this.violations[upperBound(this.violations, fromExclusive)];
    return v !== undefined && v <= toInclusive ? v : null;
  }
}

// ClientPay and ClientStatus carry no transaction id (PROTOCOL.md section 3).
function isClientRequest(d: TraceDecoder, s: number): boolean {
  const m = d.msg(s);
  return (m === MsgKind.MsgClientPay || m === MsgKind.MsgClientStatus) && d.kind(s) !== EventKind.EvPosting;
}
