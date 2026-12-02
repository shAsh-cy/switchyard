// Layout of the binary trace, as specified in docs/TRACE_FORMAT.md (version 1).
// Sizes, magic, and version are generated from internal/trace; the field
// offsets below are the tables of TRACE_FORMAT.md, which gents does not export.
import { TraceHeaderSize, TraceMagic, TraceRecordSize, TraceVersion } from "../../gen/constants.ts";

export const TRACE_MAGIC = TraceMagic;
export const TRACE_VERSION = TraceVersion;
export const HEADER_SIZE = TraceHeaderSize;
export const RECORD_SIZE = TraceRecordSize;

export const HeaderOffset = {
  magic: 0,
  version: 4,
  recordSize: 6,
  seed: 8,
  mutationBits: 16,
  profileDigest: 24,
  nodeCount: 32,
  bankCount: 33,
  reserved: 34,
} as const;

export const RecordOffset = {
  time: 0,
  cause: 8,
  txn: 16,
  msgId: 24,
  amount: 32,
  account: 40,
  account2: 48,
  kind: 56,
  node: 57,
  peer: 58,
  msg: 59,
  stateFrom: 60,
  stateTo: 61,
  result: 62,
  flags: 63,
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
