import { MsgKind, PaymentStatus, Result, Step, SwitchState, msgKindNames, resultNames, stateNames, statusNames } from "../../gen/constants.ts";

/**
 * The parties of the happy-path sequence diagram, left to right, named as
 * the recorder names its lanes: bank1 pays, bank2 is paid.
 */
export const PARTICIPANTS = ["client", "psp", "switch", "bank1", "bank2"] as const;
export type Participant = (typeof PARTICIPANTS)[number];

/** The role under a participant's name, as the recorder's lane labels give it. */
export const ROLES: Readonly<Partial<Record<Participant, string>>> = {
  psp: "payer PSP",
  bank1: "payer bank",
  bank2: "payee bank",
};

export interface SequenceStep {
  readonly from: Participant;
  readonly to: Participant;
  readonly label: string;
  /** A reply (dashed arrow) rather than a request. */
  readonly reply: boolean;
  /** A best-effort hint that the protocol does not rely on. */
  readonly hint?: boolean;
}

export interface SequenceNote {
  readonly over: Participant;
  readonly label: string;
}

export type SequenceItem = SequenceStep | SequenceNote;

export const isNote = (i: SequenceItem): i is SequenceNote => "over" in i;

const msg = (k: number) => msgKindNames[k] ?? `message ${String(k)}`;
const result = (r: number) => resultNames[r] ?? `result ${String(r)}`;
/** A reply as the recorder labels its arrow: "ReserveReply RESERVED". */
const reply = (k: number, outcome: string) => `${msg(k)} ${outcome}`;
const state = (s: number) => stateNames[s] ?? `state ${String(s)}`;
const status = (s: number) => statusNames[s] ?? `status ${String(s)}`;

/**
 * The terminal status push from the switch to the PSP, when the generated
 * constants name it: a Step or a MsgKind whose name contains "Push" or "Notify". Polling
 * stays, so the diagram shows both.
 */
export function statusPush(steps: Readonly<Record<string, number>> = Step, kinds: Readonly<Record<string, number>> = MsgKind): { readonly label: string } | null {
  const kind = Object.entries(kinds).find(([k]) => /push|notify/i.test(k));
  if (kind !== undefined) return { label: msg(kind[1]) };
  if (Object.keys(steps).some((k) => /push|notify/i.test(k))) return { label: msg(MsgKind.MsgStatusReply) };
  return null;
}

/** The happy path of docs/PROTOCOL.md section 9, with message and result names from the generated constants. */
export function happyPath(push = statusPush()): SequenceItem[] {
  const completed = status(PaymentStatus.StatusCompleted);
  const items: SequenceItem[] = [
    { from: "client", to: "psp", label: `${msg(MsgKind.MsgClientPay)}(key, fp)`, reply: false },
    { from: "psp", to: "switch", label: msg(MsgKind.MsgPay), reply: false },
    { from: "switch", to: "psp", label: reply(MsgKind.MsgStatusReply, status(PaymentStatus.StatusPending)), reply: true },
    { from: "switch", to: "bank1", label: msg(MsgKind.MsgDebitReserve), reply: false },
    { from: "bank1", to: "switch", label: reply(MsgKind.MsgReserveReply, result(Result.ResultReserved)), reply: true },
    { from: "switch", to: "bank2", label: msg(MsgKind.MsgCredit), reply: false },
    { from: "bank2", to: "switch", label: reply(MsgKind.MsgCreditReply, result(Result.ResultCredited)), reply: true },
    { from: "switch", to: "bank1", label: msg(MsgKind.MsgDebitCommit), reply: false },
    { from: "bank1", to: "switch", label: reply(MsgKind.MsgCommitReply, result(Result.ResultCommitted)), reply: true },
    { over: "switch", label: state(SwitchState.SwitchCompleted) },
  ];
  if (push !== null) {
    // The recorder labels the pushed StatusReply as it labels a reply: its name and its result.
    items.push({ from: "switch", to: "psp", label: `${msg(MsgKind.MsgStatusReply)} ${completed}`, reply: true, hint: true });
  }
  items.push(
    { from: "psp", to: "switch", label: msg(MsgKind.MsgStatus), reply: false },
    { from: "switch", to: "psp", label: reply(MsgKind.MsgStatusReply, completed), reply: true },
    { from: "psp", to: "client", label: reply(MsgKind.MsgClientReply, completed), reply: true },
  );
  return items;
}
