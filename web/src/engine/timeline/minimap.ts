import { EventKind, FlagDelayed, FlagDuplicate } from "../../gen/constants.ts";
import type { TraceDecoder } from "../trace/decoder.ts";

export interface Density {
  readonly bins: number;
  /** Events per bin. */
  readonly all: Uint32Array;
  /** Events of the selected payment per bin. */
  readonly txn: Uint32Array;
  /** Faults per bin: drops, duplicates, delays, crashes, partitions. */
  readonly faults: Uint32Array;
  readonly max: number;
}

/** Bins events by sequence number for the scrubber's minimap. */
export function density(d: TraceDecoder, bins: number, txn: bigint | null): Density {
  const n = Math.max(1, Math.floor(bins));
  const all = new Uint32Array(n);
  const sel = new Uint32Array(n);
  const faults = new Uint32Array(n);
  const per = Math.max(1, d.length) / n;
  let max = 1;
  for (let s = 1; s <= d.length; s++) {
    const b = Math.min(n - 1, Math.floor((s - 1) / per));
    const count = (all[b] ?? 0) + 1;
    all[b] = count;
    if (count > max) max = count;
    if (txn !== null && d.txn(s) === txn) sel[b] = (sel[b] ?? 0) + 1;
    const k = d.kind(s);
    const faulty =
      k === EventKind.EvDrop ||
      k === EventKind.EvCrash ||
      k === EventKind.EvPartition ||
      k === EventKind.EvClockJump ||
      (k === EventKind.EvDeliver && (d.flags(s) & (FlagDuplicate | FlagDelayed)) !== 0);
    if (faulty) faults[b] = (faults[b] ?? 0) + 1;
  }
  return { bins: n, all, txn: sel, faults, max };
}
