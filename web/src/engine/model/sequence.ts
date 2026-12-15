import { EventKind, MsgKind, NodeID, PaymentStatus, Result, SwitchState, msgKindNames, resultNames, stateNames, statusNames } from "../../gen/constants.ts";
import type { PaymentModel } from "../payment/model.ts";
import type { TraceDecoder } from "../trace/decoder.ts";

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
 * The switch states the diagram marks: CREDIT_POSTED, where the outcome is
 * decided and the switch reports COMPLETED (ADR 0024), and COMPLETED, its
 * terminal state.
 */
export const NOTED_STATES: readonly number[] = [SwitchState.SwitchCreditPosted, SwitchState.SwitchCompleted];

/**
 * The happy path of docs/PROTOCOL.md section 9 in the order the bundled
 * clean story's trace records it, with message and result names from the
 * generated constants: the switch pushes COMPLETED at CREDIT_POSTED, the PSP
 * answers the client, and the debit's commit runs alongside. A test compares
 * it with paymentSequence of that story, so it cannot drift from the trace.
 */
export function happyPath(): SequenceItem[] {
  const completed = status(PaymentStatus.StatusCompleted);
  return [
    { from: "client", to: "psp", label: msg(MsgKind.MsgClientPay), reply: false },
    { from: "psp", to: "switch", label: msg(MsgKind.MsgPay), reply: false },
    { from: "switch", to: "bank1", label: msg(MsgKind.MsgDebitReserve), reply: false },
    { from: "switch", to: "psp", label: reply(MsgKind.MsgStatusReply, status(PaymentStatus.StatusPending)), reply: true },
    { from: "bank1", to: "switch", label: reply(MsgKind.MsgReserveReply, result(Result.ResultReserved)), reply: true },
    { from: "switch", to: "bank2", label: msg(MsgKind.MsgCredit), reply: false },
    { from: "bank2", to: "switch", label: reply(MsgKind.MsgCreditReply, result(Result.ResultCredited)), reply: true },
    { over: "switch", label: state(SwitchState.SwitchCreditPosted) },
    // The terminal notification (ADR 0016): it answers no request, so it is drawn as a hint.
    { from: "switch", to: "psp", label: reply(MsgKind.MsgStatusReply, completed), reply: true, hint: true },
    { from: "switch", to: "bank1", label: msg(MsgKind.MsgDebitCommit), reply: false },
    { from: "bank1", to: "switch", label: reply(MsgKind.MsgCommitReply, result(Result.ResultCommitted)), reply: true },
    { from: "psp", to: "client", label: reply(MsgKind.MsgClientReply, completed), reply: true },
    { over: "switch", label: state(SwitchState.SwitchCompleted) },
  ];
}

function isParticipant(name: string): name is Participant {
  return (PARTICIPANTS as readonly string[]).includes(name);
}

/**
 * A payment's sequence as its trace records it: the first copy of each
 * message in send order, and the switch's entries into NOTED_STATES.
 * Retries and duplicates are left out, as the diagram draws one copy of
 * each message.
 */
export function paymentSequence(model: PaymentModel, d: TraceDecoder): SequenceItem[] {
  const name = (node: number): Participant => {
    const n = model.station(node)?.name ?? "";
    if (!isParticipant(n)) throw new Error(`node ${String(node)} is not a participant of the diagram`);
    return n;
  };
  const at: { seq: number; item: SequenceItem }[] = [];
  for (const c of model.cars) {
    if (c.trip > 1 || c.duplicate) continue;
    const step: SequenceStep = { from: name(c.from), to: name(c.to), label: c.label, reply: c.kind === "reply" };
    at.push({ seq: c.send, item: c.notification ? { ...step, hint: true } : step });
  }
  for (let s = 1; s <= d.length; s++) {
    if (d.kind(s) !== EventKind.EvTransition || d.node(s) !== NodeID.NodeSwitch || d.txn(s) !== model.txn) continue;
    if (NOTED_STATES.includes(d.stateTo(s))) at.push({ seq: s, item: { over: "switch", label: state(d.stateTo(s)) } });
  }
  return at.sort((a, b) => a.seq - b.seq).map((x) => x.item);
}
