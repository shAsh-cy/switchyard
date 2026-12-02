import {
  HEADER_SIZE,
  HeaderOffset,
  RECORD_SIZE,
  RecordOffset,
  TRACE_MAGIC,
  TRACE_VERSION,
  type TraceEvent,
  type TraceHeader,
} from "./format.ts";

export type RecordInput = Omit<TraceEvent, "seq">;
export type HeaderInput = Omit<TraceHeader, "version" | "recordSize">;

/**
 * Encodes records in the trace format. The simulator's Go encoder is the
 * source of real traces; this one exists for synthetic fixtures, benchmark
 * traces, and to show sandbox transition histories on the timeline.
 */
export class TraceWriter {
  private buffer: ArrayBuffer;
  private view: DataView;
  private count = 0;

  constructor(header: HeaderInput, capacity = 256) {
    this.buffer = new ArrayBuffer(HEADER_SIZE + RECORD_SIZE * Math.max(1, capacity));
    this.view = new DataView(this.buffer);
    for (let i = 0; i < TRACE_MAGIC.length; i++) {
      this.view.setUint8(HeaderOffset.magic + i, TRACE_MAGIC.charCodeAt(i));
    }
    this.view.setUint16(HeaderOffset.version, TRACE_VERSION, true);
    this.view.setUint16(HeaderOffset.recordSize, RECORD_SIZE, true);
    this.view.setBigUint64(HeaderOffset.seed, header.seed, true);
    this.view.setBigUint64(HeaderOffset.mutationBits, header.mutationBits, true);
    this.view.setBigUint64(HeaderOffset.profileDigest, header.profileDigest, true);
    this.view.setUint8(HeaderOffset.nodeCount, header.nodeCount);
    this.view.setUint8(HeaderOffset.bankCount, header.bankCount);
  }

  get length(): number {
    return this.count;
  }

  /** Appends a record and returns its sequence number. */
  push(r: RecordInput): number {
    this.grow();
    const b = HEADER_SIZE + this.count * RECORD_SIZE;
    const v = this.view;
    v.setBigInt64(b + RecordOffset.time, r.time, true);
    v.setBigUint64(b + RecordOffset.cause, r.cause, true);
    v.setBigUint64(b + RecordOffset.txn, r.txn, true);
    v.setBigUint64(b + RecordOffset.msgId, r.msgId, true);
    v.setBigInt64(b + RecordOffset.amount, r.amount, true);
    v.setBigUint64(b + RecordOffset.account, r.account, true);
    v.setBigUint64(b + RecordOffset.account2, r.account2, true);
    v.setUint8(b + RecordOffset.kind, r.kind);
    v.setUint8(b + RecordOffset.node, r.node);
    v.setUint8(b + RecordOffset.peer, r.peer);
    v.setUint8(b + RecordOffset.msg, r.msg);
    v.setUint8(b + RecordOffset.stateFrom, r.stateFrom);
    v.setUint8(b + RecordOffset.stateTo, r.stateTo);
    v.setUint8(b + RecordOffset.result, r.result);
    v.setUint8(b + RecordOffset.flags, r.flags);
    this.count++;
    return this.count;
  }

  private grow(): void {
    const needed = HEADER_SIZE + (this.count + 1) * RECORD_SIZE;
    if (needed <= this.buffer.byteLength) {
      return;
    }
    const next = new ArrayBuffer(HEADER_SIZE + (this.buffer.byteLength - HEADER_SIZE) * 2);
    new Uint8Array(next).set(new Uint8Array(this.buffer));
    this.buffer = next;
    this.view = new DataView(next);
  }

  /** Returns a buffer holding exactly the header and the records written. */
  finish(): ArrayBuffer {
    return this.buffer.slice(0, HEADER_SIZE + this.count * RECORD_SIZE);
  }
}

/** A record with every field zero, for spreading. */
export const emptyRecord: RecordInput = {
  time: 0n,
  cause: 0n,
  txn: 0n,
  msgId: 0n,
  amount: 0n,
  account: 0n,
  account2: 0n,
  kind: 0,
  node: 0,
  peer: 0,
  msg: 0,
  stateFrom: 0,
  stateTo: 0,
  result: 0,
  flags: 0,
};
