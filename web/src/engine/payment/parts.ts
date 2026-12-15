import { CreditState, DebitState, EventKind, MsgKind, PSPState, SwitchState } from "../../gen/constants.ts";
import type { TraceDecoder } from "../trace/decoder.ts";
import type { Aspect, PaymentPart } from "./types.ts";

/**
 * What each event kind changes in the payment's picture. Typed over every
 * EventKind, so a kind added to the generated constants does not compile
 * until it is given a part, and a test checks the same at run time.
 */
export const EVENT_PARTS: Readonly<Record<EventKind, PaymentPart>> = {
  [EventKind.EvNone]: "none",
  [EventKind.EvTransition]: "signal",
  [EventKind.EvPrune]: "prune",
  [EventKind.EvPosting]: "ledger",
  [EventKind.EvIgnored]: "fence",
  [EventKind.EvSend]: "car",
  [EventKind.EvDeliver]: "car",
  [EventKind.EvDrop]: "car",
  [EventKind.EvTimer]: "timer",
  [EventKind.EvCrash]: "power",
  [EventKind.EvRestart]: "power",
  [EventKind.EvPartition]: "block",
  [EventKind.EvHeal]: "block",
  [EventKind.EvClockJump]: "clock",
  [EventKind.EvPhase]: "phase",
  [EventKind.EvViolation]: "alarm",
  [EventKind.EvEnd]: "end",
};

/** The part an event kind changes; "none" for a kind the trace format does not define. */
export function partOf(kind: number): PaymentPart {
  return (EVENT_PARTS as Readonly<Record<number, PaymentPart | undefined>>)[kind] ?? "none";
}

/**
 * The part event `seq` changes: its kind's, except that a stale deadline ignored (an Ignored event that carries no
 * message) changes the deadline signals, not the cars: no car is there to be ignored.
 */
export function partAt(d: TraceDecoder, seq: number): PaymentPart {
  const kind = d.kind(seq);
  if (kind === EventKind.EvIgnored && d.msg(seq) === MsgKind.MsgNone) return "timer";
  return partOf(kind);
}

const clear = new Set<number>([SwitchState.SwitchCompleted, PSPState.PSPCompleted, DebitState.DebitCommitted, CreditState.CreditApplied]);
const danger = new Set<number>([SwitchState.SwitchFailed, PSPState.PSPFailed, DebitState.DebitDeclined, CreditState.CreditDeclined]);
const reversed = new Set<number>([
  SwitchState.SwitchReversed,
  PSPState.PSPReversed,
  DebitState.DebitVoided,
  DebitState.DebitTombstone,
  CreditState.CreditCancelled,
]);

/** The signal aspect of any actor's state code (the codes of every state machine are distinct). */
export function aspectOf(state: number): Aspect {
  if (state === 0) return "dark";
  if (clear.has(state)) return "clear";
  if (danger.has(state)) return "danger";
  if (reversed.has(state)) return "reversed";
  return "caution";
}

/** Whether a bank state is a tombstone: a void or a cancel that arrived before its request (docs/PROTOCOL.md section 7). */
export function isTombstone(state: number): boolean {
  return state === DebitState.DebitTombstone || state === CreditState.CreditCancelled;
}
