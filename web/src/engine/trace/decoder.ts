import {
  HEADER_SIZE,
  HeaderOffset,
  RECORD_SIZE,
  RecordOffset,
  TRACE_MAGIC,
  TRACE_VERSION,
  TraceFormatError,
  type TraceEvent,
  type TraceHeader,
} from "./format.ts";

const TWO_32 = 4294967296;

/**
 * Read access to one trace. Records are addressed by sequence number, which
 * starts at 1 (docs/TRACE_FORMAT.md). Every accessor is O(1).
 *
 * The narrow accessors return plain numbers for the fields the timeline reads
 * on every frame, so the hot path allocates nothing. `event` returns the full
 * record with BigInt fields.
 */
export interface TraceDecoder {
  readonly header: TraceHeader;
  /** Number of records. Valid sequence numbers are 1..length. */
  readonly length: number;
  event(seq: number): TraceEvent;
  kind(seq: number): number;
  node(seq: number): number;
  peer(seq: number): number;
  msg(seq: number): number;
  stateFrom(seq: number): number;
  stateTo(seq: number): number;
  result(seq: number): number;
  flags(seq: number): number;
  /** Virtual time in nanoseconds. Exact below 2^53 ns (about 104 days). */
  timeNs(seq: number): number;
  /** Causal parent sequence number, 0 for a root. */
  causeSeq(seq: number): number;
  txn(seq: number): bigint;
  msgId(seq: number): bigint;
  amount(seq: number): bigint;
  account(seq: number): bigint;
  account2(seq: number): bigint;
}

/** Decodes a version 1 trace held in an ArrayBuffer, without copying it. */
export class BinaryTraceDecoder implements TraceDecoder {
  readonly header: TraceHeader;
  readonly length: number;
  private readonly view: DataView;
  private readonly bytes: Uint8Array;

  constructor(buffer: ArrayBuffer) {
    if (buffer.byteLength < HEADER_SIZE) {
      throw new TraceFormatError(`trace is ${buffer.byteLength} bytes, shorter than the ${HEADER_SIZE}-byte header`);
    }
    if ((buffer.byteLength - HEADER_SIZE) % RECORD_SIZE !== 0) {
      throw new TraceFormatError(
        `trace length ${buffer.byteLength} is not ${HEADER_SIZE} + ${RECORD_SIZE} * k`,
      );
    }
    this.view = new DataView(buffer);
    this.bytes = new Uint8Array(buffer);
    this.header = this.readHeader();
    this.length = (buffer.byteLength - HEADER_SIZE) / RECORD_SIZE;
  }

  private readHeader(): TraceHeader {
    const magic = String.fromCharCode(
      this.view.getUint8(0),
      this.view.getUint8(1),
      this.view.getUint8(2),
      this.view.getUint8(3),
    );
    if (magic !== TRACE_MAGIC) {
      throw new TraceFormatError(`bad magic ${JSON.stringify(magic)}, want ${TRACE_MAGIC}`);
    }
    const version = this.view.getUint16(HeaderOffset.version, true);
    if (version !== TRACE_VERSION) {
      throw new TraceFormatError(`unsupported trace version ${version}, want ${TRACE_VERSION}`);
    }
    const recordSize = this.view.getUint16(HeaderOffset.recordSize, true);
    if (recordSize !== RECORD_SIZE) {
      throw new TraceFormatError(`record size ${recordSize}, want ${RECORD_SIZE}`);
    }
    for (let i: number = HeaderOffset.reserved; i < HEADER_SIZE; i++) {
      if (this.view.getUint8(i) !== 0) {
        throw new TraceFormatError(`reserved header byte ${i} is not zero`);
      }
    }
    return {
      version,
      recordSize,
      seed: this.view.getBigUint64(HeaderOffset.seed, true),
      mutationBits: this.view.getBigUint64(HeaderOffset.mutationBits, true),
      profileDigest: this.view.getBigUint64(HeaderOffset.profileDigest, true),
      nodeCount: this.view.getUint8(HeaderOffset.nodeCount),
      bankCount: this.view.getUint8(HeaderOffset.bankCount),
    };
  }

  private base(seq: number): number {
    if (!Number.isInteger(seq) || seq < 1 || seq > this.length) {
      throw new RangeError(`sequence ${seq} outside 1..${this.length}`);
    }
    return HEADER_SIZE + (seq - 1) * RECORD_SIZE;
  }

  private byte(seq: number, offset: number): number {
    return this.bytes[this.base(seq) + offset] ?? 0;
  }

  event(seq: number): TraceEvent {
    const b = this.base(seq);
    const v = this.view;
    return {
      seq,
      time: v.getBigInt64(b + RecordOffset.time, true),
      cause: v.getBigUint64(b + RecordOffset.cause, true),
      txn: v.getBigUint64(b + RecordOffset.txn, true),
      msgId: v.getBigUint64(b + RecordOffset.msgId, true),
      amount: v.getBigInt64(b + RecordOffset.amount, true),
      account: v.getBigUint64(b + RecordOffset.account, true),
      account2: v.getBigUint64(b + RecordOffset.account2, true),
      kind: v.getUint8(b + RecordOffset.kind),
      node: v.getUint8(b + RecordOffset.node),
      peer: v.getUint8(b + RecordOffset.peer),
      msg: v.getUint8(b + RecordOffset.msg),
      stateFrom: v.getUint8(b + RecordOffset.stateFrom),
      stateTo: v.getUint8(b + RecordOffset.stateTo),
      result: v.getUint8(b + RecordOffset.result),
      flags: v.getUint8(b + RecordOffset.flags),
    };
  }

  kind(seq: number): number {
    return this.byte(seq, RecordOffset.kind);
  }
  node(seq: number): number {
    return this.byte(seq, RecordOffset.node);
  }
  peer(seq: number): number {
    return this.byte(seq, RecordOffset.peer);
  }
  msg(seq: number): number {
    return this.byte(seq, RecordOffset.msg);
  }
  stateFrom(seq: number): number {
    return this.byte(seq, RecordOffset.stateFrom);
  }
  stateTo(seq: number): number {
    return this.byte(seq, RecordOffset.stateTo);
  }
  result(seq: number): number {
    return this.byte(seq, RecordOffset.result);
  }
  flags(seq: number): number {
    return this.byte(seq, RecordOffset.flags);
  }

  timeNs(seq: number): number {
    const b = this.base(seq) + RecordOffset.time;
    return this.view.getInt32(b + 4, true) * TWO_32 + this.view.getUint32(b, true);
  }

  causeSeq(seq: number): number {
    const b = this.base(seq) + RecordOffset.cause;
    return this.view.getUint32(b + 4, true) * TWO_32 + this.view.getUint32(b, true);
  }

  txn(seq: number): bigint {
    return this.view.getBigUint64(this.base(seq) + RecordOffset.txn, true);
  }
  msgId(seq: number): bigint {
    return this.view.getBigUint64(this.base(seq) + RecordOffset.msgId, true);
  }
  amount(seq: number): bigint {
    return this.view.getBigInt64(this.base(seq) + RecordOffset.amount, true);
  }
  account(seq: number): bigint {
    return this.view.getBigUint64(this.base(seq) + RecordOffset.account, true);
  }
  account2(seq: number): bigint {
    return this.view.getBigUint64(this.base(seq) + RecordOffset.account2, true);
  }
}
