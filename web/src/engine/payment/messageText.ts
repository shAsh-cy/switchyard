import { Result, resultNames, statusNames } from "../../gen/constants.ts";
import type { Aspect } from "./types.ts";

/** What a message answers: its result or status ("RESERVED", "PENDING"), and the reason of a refusal, or nulls. */
export interface MessageResult {
  readonly outcome: string | null;
  readonly reason: string | null;
}

/**
 * A message as every view of the run writes it: the train graph's labels and the fits that make room for them, and
 * the departure board. Built by messageText alone.
 */
export interface MessageText {
  /** "CreditReply". */
  readonly name: string;
  /** "CREDITED", "DECLINED (INSUFFICIENT_FUNDS)", or null for a request. */
  readonly outcome: string | null;
  readonly reply: boolean;
  /** The switch's unsolicited terminal StatusReply (ADR 0016). */
  readonly notification: boolean;
  /** The outcome's signal aspect, the same as the yard's for the state it reports; dark for a request. */
  readonly aspect: Aspect;
  /** The full form: its name and outcome, "CreditReply CREDITED". A view adds where it goes and its fate. */
  readonly full: string;
  /** The short form: its name, with its outcome for a notification, "StatusReply COMPLETED", whose outcome is its point. */
  readonly short: string;
}

/** The aspect of each result and status a reply carries, by the name the trace's constants give it. */
const OUTCOME_ASPECTS: ReadonlyMap<string, Aspect> = new Map<string, Aspect>([
  [resultNames[Result.ResultReserved] ?? "", "caution"],
  [resultNames[Result.ResultOpened] ?? "", "caution"],
  [resultNames[Result.ResultDeclined] ?? "", "danger"],
  [resultNames[Result.ResultCommitted] ?? "", "clear"],
  [resultNames[Result.ResultCredited] ?? "", "clear"],
  [resultNames[Result.ResultAlreadyCredited] ?? "", "clear"],
  [resultNames[Result.ResultVoided] ?? "", "reversed"],
  [resultNames[Result.ResultCancelled] ?? "", "reversed"],
  [statusNames[1] ?? "", "caution"],
  [statusNames[2] ?? "", "clear"],
  [statusNames[3] ?? "", "danger"],
  [statusNames[4] ?? "", "reversed"],
  [statusNames[5] ?? "", "danger"],
]);

/** The signal aspect of a reply's outcome; caution for one not listed (UNKNOWN), dark for a request's null. */
export function outcomeAspect(outcome: string | null): Aspect {
  return outcome === null ? "dark" : (OUTCOME_ASPECTS.get(outcome) ?? "caution");
}

/** The one place a message's words are put together, from its name, its result or status, and the reason of a refusal. */
export function messageText(name: string, result: MessageResult, reply: boolean, notification: boolean): MessageText {
  const { outcome: bare, reason } = result;
  const outcome = bare !== null && reason !== null ? `${bare} (${reason})` : bare;
  const full = outcome === null ? name : `${name} ${outcome}`;
  return { name, outcome, reply, notification, aspect: outcomeAspect(bare), full, short: notification ? full : name };
}
