import { EventKind, InvariantID } from "../../gen/constants.ts";
import { invariantName } from "../model/describe.ts";
import { formatDelta } from "../model/units.ts";
import type { TraceDecoder } from "../trace/decoder.ts";
import { conservation, ledgerRows, type Conservation, type LedgerRow } from "./ledgerView.ts";
import type { ReplayState, ViolationRecord } from "./replay.ts";

/** What the weighbridge weighs after an event: the drift, and the amount that tips it fully. */
export interface Weighbridge {
  /** Customer money plus holds less the initial total. */
  readonly drift: bigint;
  /** Money not conserved. */
  readonly unbalanced: boolean;
  /** A drift that is money in flight, not an imbalance. */
  readonly inFlight: boolean;
  /** One payment's amount: the selected payment's, or else the largest seen; 0 with no payment. */
  readonly reference: bigint;
}

/** How an invariant stands after an event. */
export type InvariantStanding = "violated" | "at quiescence" | "not reached" | "holds";

export interface InvariantRow {
  readonly id: number;
  /** "I3 atomicity". */
  readonly name: string;
  readonly standing: InvariantStanding;
  /** The event that violated it, else null. */
  readonly seq: number | null;
}

/** The ledger and the checker after one event, as the inspector and the freeze-frame show them. */
export interface Inspection {
  readonly seq: number;
  readonly conservation: Conservation;
  readonly weighbridge: Weighbridge;
  /** Every account but funding, with what the event moved. */
  readonly rows: readonly LedgerRow[];
  readonly invariants: readonly InvariantRow[];
  /** The last violation the checker recorded by this event, else null. */
  readonly broken: ViolationRecord | null;
  /**
   * The freeze-frame's line when money is not conserved: "-500.00 INR destroyed, money not conserved"; else null.
   */
  readonly imbalance: string | null;
}

const INVARIANTS = Object.values(InvariantID).filter((v) => v !== 0);

/** When each invariant is checked, as docs/INVARIANTS.md has it: the Invariants tab says it above the list. */
export const CHECKED_WHEN =
  "I1 to I6 and I11 are checked after every event. I7 to I9 are checked at quiescence, after the heal phase. I10 is checked by the simulated client.";
/** I7 to I9 are checked once the run is quiet, after the heal phase (docs/INVARIANTS.md). */
const QUIESCENCE = new Set<number>([InvariantID.InvI7, InvariantID.InvI8, InvariantID.InvI9]);

/**
 * Reads the ledger and the checker from the replayed state after event
 * `state.seq`, with `txn` the payment whose amount scales the weighbridge.
 * It copies what it keeps: the state goes on to later events.
 */
export function inspect(state: ReplayState, d: TraceDecoder, txn: bigint | null): Inspection {
  const c = conservation(state);
  const drift = c.summary.customerDrift;
  const unbalanced = c.status === "unbalanced";
  return {
    seq: state.seq,
    conservation: c,
    weighbridge: { drift, unbalanced, inFlight: c.status === "in-flight" && drift !== 0n, reference: reference(state, txn) },
    rows: ledgerRows(state, d, state.seq),
    invariants: invariantRows(state, d),
    broken: state.violations.at(-1) ?? null,
    imbalance: unbalanced ? `${formatDelta(drift)}\u00a0INR ${drift > 0n ? "created" : "destroyed"}, money not conserved` : null,
  };
}

function reference(state: ReplayState, txn: bigint | null): bigint {
  let ref = txn === null ? 0n : (state.txns.get(txn)?.amount ?? 0n);
  if (ref === 0n) for (const t of state.txns.values()) if (t.amount > ref) ref = t.amount;
  return ref;
}

function invariantRows(state: ReplayState, d: TraceDecoder): InvariantRow[] {
  const ended = state.seq === d.length && d.length > 0 && d.kind(d.length) === EventKind.EvEnd;
  const stopped = state.violations.length > 0;
  return INVARIANTS.map((id) => {
    const v = state.violations.find((x) => x.invariant === id);
    let standing: InvariantStanding = "holds";
    if (v !== undefined) standing = "violated";
    else if (QUIESCENCE.has(id) && !(ended && !stopped)) standing = stopped ? "not reached" : "at quiescence";
    return { id, name: invariantName(id), standing, seq: v?.seq ?? null };
  });
}
