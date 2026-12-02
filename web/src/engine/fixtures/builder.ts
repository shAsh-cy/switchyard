import { EventKind, FlagAsymmetric } from "../../gen/constants.ts";
import { TraceWriter, emptyRecord, type HeaderInput, type RecordInput } from "../trace/writer.ts";

/** Handle to a record added to a StoryBuilder, resolved to a seq on finish. */
export type Ref = number & { readonly __ref: unique symbol };

export interface MessageFields {
  readonly txn?: bigint;
  readonly msgId: bigint;
  readonly amount?: bigint;
  readonly account?: bigint;
  readonly account2?: bigint;
  readonly result?: number;
  readonly reason?: number;
  readonly status?: number;
}

interface Pending {
  readonly order: number;
  readonly record: RecordInput;
  readonly cause: Ref | null;
}

const NS_PER_US = 1000n;

/**
 * Builds synthetic traces from scripted events. Events carry explicit virtual
 * times in microseconds and causal parents as handles; `finish` orders them by
 * time (stable on insertion order), assigns sequence numbers, and resolves
 * causes. It encodes what a script says happened; it does not decide anything.
 */
export class StoryBuilder {
  private readonly header: HeaderInput;
  private readonly pending: Pending[] = [];

  constructor(header: HeaderInput) {
    this.header = header;
  }

  private add(timeUs: number, cause: Ref | null, fields: Partial<RecordInput>): Ref {
    const order = this.pending.length;
    this.pending.push({
      order,
      cause,
      record: { ...emptyRecord, ...fields, time: BigInt(Math.round(timeUs)) * NS_PER_US },
    });
    return order as Ref;
  }

  private recordOf(ref: Ref): RecordInput {
    const p = this.pending[ref];
    if (p === undefined) {
      throw new RangeError(`unknown ref ${ref}`);
    }
    return p.record;
  }

  phase(t: number, phase: number): Ref {
    return this.add(t, null, { kind: EventKind.EvPhase, result: phase });
  }

  posting(t: number, cause: Ref | null, bank: number, txn: bigint, msg: number, amount: bigint, from: bigint, to: bigint): Ref {
    return this.add(t, cause, { kind: EventKind.EvPosting, node: bank, txn, msg, amount, account: from, account2: to });
  }

  transition(t: number, cause: Ref | null, node: number, txn: bigint, from: number, to: number): Ref {
    return this.add(t, cause, { kind: EventKind.EvTransition, node, txn, stateFrom: from, stateTo: to });
  }

  send(t: number, cause: Ref | null, from: number, to: number, msg: number, f: MessageFields): Ref {
    return this.add(t, cause, {
      kind: EventKind.EvSend,
      node: from,
      peer: to,
      msg,
      txn: f.txn ?? 0n,
      msgId: f.msgId,
      amount: f.amount ?? 0n,
      account: f.account ?? 0n,
      account2: f.account2 ?? 0n,
      stateFrom: f.reason ?? 0,
      stateTo: f.status ?? 0,
      result: f.result ?? 0,
    });
  }

  /** Delivery of a sent message to its receiver. */
  deliver(t: number, send: Ref, flags = 0): Ref {
    const s = this.recordOf(send);
    return this.add(t, send, { kind: EventKind.EvDeliver, node: s.peer, peer: s.node, msg: s.msg, msgId: s.msgId, txn: s.txn, flags });
  }

  drop(t: number, send: Ref): Ref {
    const s = this.recordOf(send);
    return this.add(t, send, { kind: EventKind.EvDrop, node: s.peer, peer: s.node, msg: s.msg, msgId: s.msgId, txn: s.txn });
  }

  /** A delivered message the actor observed and ignored. */
  ignored(t: number, deliver: Ref, result: number): Ref {
    const d = this.recordOf(deliver);
    return this.add(t, deliver, { kind: EventKind.EvIgnored, node: d.node, peer: d.peer, msg: d.msg, msgId: d.msgId, txn: d.txn, result });
  }

  timer(t: number, cause: Ref | null, node: number, txn: bigint, kind: number): Ref {
    return this.add(t, cause, { kind: EventKind.EvTimer, node, txn, result: kind });
  }

  crash(t: number, node: number, flags = 0): Ref {
    return this.add(t, null, { kind: EventKind.EvCrash, node, flags });
  }

  restart(t: number, node: number): Ref {
    return this.add(t, null, { kind: EventKind.EvRestart, node });
  }

  partition(t: number, from: number, to: number, asymmetric = false): Ref {
    return this.add(t, null, { kind: EventKind.EvPartition, node: from, peer: to, flags: asymmetric ? FlagAsymmetric : 0 });
  }

  heal(t: number, from: number, to: number): Ref {
    return this.add(t, null, { kind: EventKind.EvHeal, node: from, peer: to });
  }

  violation(t: number, cause: Ref, node: number, txn: bigint, amount: bigint, invariant: number): Ref {
    return this.add(t, cause, { kind: EventKind.EvViolation, node, txn, amount, result: invariant });
  }

  end(t: number, stateHash: bigint): Ref {
    return this.add(t, null, { kind: EventKind.EvEnd, account: stateHash });
  }

  finish(): ArrayBuffer {
    const sorted = [...this.pending].sort((a, b) =>
      a.record.time === b.record.time ? a.order - b.order : a.record.time < b.record.time ? -1 : 1,
    );
    const seqOf = new Map<number, number>();
    sorted.forEach((p, i) => seqOf.set(p.order, i + 1));
    const w = new TraceWriter(this.header, sorted.length);
    sorted.forEach((p, i) => {
      let cause = 0n;
      if (p.cause !== null) {
        const c = seqOf.get(p.cause);
        if (c === undefined || c >= i + 1) {
          throw new Error(`event ${i + 1} has cause ${c ?? "unknown"} that does not precede it`);
        }
        cause = BigInt(c);
      }
      w.push({ ...p.record, cause });
    });
    return w.finish();
  }
}

/** FNV-1a 64 of a string's UTF-8 bytes. */
export function fnv1a64(text: string): bigint {
  let h = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(text)) {
    h ^= BigInt(byte);
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h;
}
