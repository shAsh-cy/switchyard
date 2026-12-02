// Layout of the binary trace, as specified in docs/TRACE_FORMAT.md (version 1).
// Sizes, magic, version, and field offsets are generated from internal/trace.
import {
  TraceHeaderOffset,
  TraceHeaderSize,
  TraceMagic,
  TraceRecordOffset,
  TraceRecordSize,
  TraceVersion,
} from "../../gen/constants.ts";

export const TRACE_MAGIC = TraceMagic;
export const TRACE_VERSION = TraceVersion;
export const HEADER_SIZE = TraceHeaderSize;
export const RECORD_SIZE = TraceRecordSize;

/** Header field offsets under the names of TraceHeader. */
export const HeaderOffset = {
  magic: TraceHeaderOffset.magic,
  version: TraceHeaderOffset.version,
  recordSize: TraceHeaderOffset.recordSize,
  seed: TraceHeaderOffset.seed,
  mutationBits: TraceHeaderOffset.mutations,
  profileDigest: TraceHeaderOffset.profileDigest,
  nodeCount: TraceHeaderOffset.nodes,
  bankCount: TraceHeaderOffset.banks,
  reserved: TraceHeaderOffset.reserved,
} as const;

/** Record field offsets under the names of TraceEvent. */
export const RecordOffset = {
  time: TraceRecordOffset.time,
  cause: TraceRecordOffset.cause,
  txn: TraceRecordOffset.txn,
  msgId: TraceRecordOffset.msgID,
  amount: TraceRecordOffset.amount,
  account: TraceRecordOffset.account,
  account2: TraceRecordOffset.account2,
  kind: TraceRecordOffset.kind,
  node: TraceRecordOffset.node,
  peer: TraceRecordOffset.peer,
  msg: TraceRecordOffset.msg,
  stateFrom: TraceRecordOffset.stateFrom,
  stateTo: TraceRecordOffset.stateTo,
  result: TraceRecordOffset.result,
  flags: TraceRecordOffset.flags,
} as const;

export interface TraceHeader {
  readonly version: number;
  readonly recordSize: number;
  readonly seed: bigint;
  readonly mutationBits: bigint;
  readonly profileDigest: bigint;
  readonly nodeCount: number;
  readonly bankCount: number;
}

/** One decoded record. u64 and i64 fields are BigInt, byte fields are numbers. */
export interface TraceEvent {
  readonly seq: number;
  readonly time: bigint;
  readonly cause: bigint;
  readonly txn: bigint;
  readonly msgId: bigint;
  readonly amount: bigint;
  readonly account: bigint;
  readonly account2: bigint;
  readonly kind: number;
  readonly node: number;
  readonly peer: number;
  readonly msg: number;
  readonly stateFrom: number;
  readonly stateTo: number;
  readonly result: number;
  readonly flags: number;
}

export class TraceFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TraceFormatError";
  }
}
