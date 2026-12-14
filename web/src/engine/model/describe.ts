import {
  EventKind,
  FlagAsymmetric,
  FlagDelayed,
  FlagDuplicate,
  FlagMidStep,
  FlagReordered,
  FlagTorn,
  MsgKind,
  Result,
  Step,
  SwitchState,
  TimerKind,
  eventKindNames,
  invariantNames,
  msgKindNames,
  phaseNames,
  reasonNames,
  resultNames,
  stateNames,
  statusNames,
} from "../../gen/constants.ts";
import type { TraceDecoder } from "../trace/decoder.ts";
import { accountLabel, msgStep, nodeName, postingStep } from "./ids.ts";
import { formatPaise } from "./units.ts";

export function msgName(kind: number): string {
  return msgKindNames[kind] ?? `msg ${kind}`;
}

const timerLabels: Readonly<Record<number, string>> = {
  [TimerKind.TimerRetry]: "retry",
  [TimerKind.TimerReserveDeadline]: "reserve deadline",
  [TimerKind.TimerCreditDeadline]: "credit deadline",
  [TimerKind.TimerClientDeadline]: "client deadline",
  [TimerKind.TimerStatusPoll]: "status poll",
};

/** A timer's name as the timeline labels it: "retry", "credit deadline". */
export function timerName(kind: number): string {
  return timerLabels[kind] ?? "timer";
}

export function stateName(code: number): string {
  return stateNames[code] ?? `state ${code}`;
}

export function invariantName(id: number): string {
  return invariantNames[id] ?? `invariant ${id}`;
}

/** Short invariant label, "I3". */
export function invariantLabel(id: number): string {
  return `I${id}`;
}

export function kindName(kind: number): string {
  return eventKindNames[kind] ?? `kind ${kind}`;
}

export function flagNames(flags: number): string[] {
  const out: string[] = [];
  const table: [number, string][] = [
    [FlagDuplicate, "duplicate"],
    [FlagDelayed, "delayed"],
    [FlagReordered, "reordered"],
    [FlagTorn, "torn"],
    [FlagMidStep, "mid-step"],
    [FlagAsymmetric, "asymmetric"],
  ];
  for (const [bit, name] of table) {
    if ((flags & bit) !== 0) out.push(name);
  }
  return out;
}

const replyKinds = new Set<number>([
  MsgKind.MsgReserveReply,
  MsgKind.MsgCommitReply,
  MsgKind.MsgVoidReply,
  MsgKind.MsgCreditReply,
  MsgKind.MsgCancelReply,
  MsgKind.MsgOpenReply,
]);
const statusKinds = new Set<number>([MsgKind.MsgStatusReply, MsgKind.MsgClientReply]);

/** Whether a message kind answers a request: a bank reply or a status reply. */
export function isReply(msg: number): boolean {
  return replyKinds.has(msg) || statusKinds.has(msg);
}

/**
 * Whether the message at seq is the switch's terminal status notification: a
 * StatusReply it pushes to the PSP after its terminal commit, not an answer
 * to a Status poll (ADR 0016). Read from the step in the message id.
 */
export function isNotification(d: TraceDecoder, seq: number): boolean {
  return d.msg(seq) === MsgKind.MsgStatusReply && msgStep(d.msgId(seq)) === Step.StepNotify;
}

/** What a message answers: its result or status ("RESERVED", "PENDING"), and the reason of a refusal, or nulls. */
export interface MessageResult {
  readonly outcome: string | null;
  readonly reason: string | null;
}

/** The result or status a message carries, and its reason, read from the record of its send. */
export function messageResult(d: TraceDecoder, seq: number): MessageResult {
  const msg = d.msg(seq);
  if (replyKinds.has(msg)) {
    const outcome = resultNames[d.result(seq)] ?? null;
    // A reply records its reason in the stateFrom byte (docs/TRACE_FORMAT.md).
    const reason = d.stateFrom(seq);
    return { outcome, reason: reason !== 0 && outcome !== null ? (reasonNames[reason] ?? String(reason)) : null };
  }
  if (statusKinds.has(msg)) return { outcome: statusNames[d.stateTo(seq)] ?? null, reason: null };
  return { outcome: null, reason: null };
}

/** The result or status a message carries, for labels: "RESERVED", "PENDING", "DECLINED (INSUFFICIENT_FUNDS)". */
export function messageOutcome(d: TraceDecoder, seq: number): string | null {
  const r = messageResult(d, seq);
  return r.reason !== null && r.outcome !== null ? `${r.outcome} (${r.reason})` : r.outcome;
}

function messageLabel(d: TraceDecoder, seq: number): string {
  const outcome = d.kind(seq) === EventKind.EvSend ? messageOutcome(d, seq) : null;
  const name = msgName(d.msg(seq));
  const label = outcome === null ? name : `${name} ${outcome}`;
  return label;
}

/**
 * An event's line without the leading node name, for a table whose node
 * column already names it: "posts credit ... to bank2/16" rather than
 * "bank2 posts credit ...", so the end of a long line is not cut.
 */
export function withoutNode(text: string, node: string): string {
  return text.startsWith(`${node} `) ? text.slice(node.length + 1) : text;
}

/** One line in plain language for an event, for the event table and inspector. */
export function describeEvent(d: TraceDecoder, seq: number): string {
  const node = nodeName(d.node(seq));
  const peer = nodeName(d.peer(seq));
  const flags = flagNames(d.flags(seq));
  const suffix = flags.length > 0 ? ` (${flags.join(", ")})` : "";
  switch (d.kind(seq)) {
    case EventKind.EvTransition: {
      // Every state machine's zero state means the node had no record of the payment yet.
      if (d.stateFrom(seq) === SwitchState.SwitchNone) return `${node} records txn ${d.txn(seq)} as ${stateName(d.stateTo(seq))}`;
      return `${node} txn ${d.txn(seq)}: ${stateName(d.stateFrom(seq))} to ${stateName(d.stateTo(seq))}`;
    }
    case EventKind.EvPosting: {
      const step = postingStep(d.msg(seq));
      return `${node} posts ${step} ${formatPaise(d.amount(seq))} INR from ${accountLabel(d.account(seq))} to ${accountLabel(d.account2(seq))}`;
    }
    case EventKind.EvIgnored: {
      // A stale deadline (no message): result carries the timer kind, not a reply result.
      if (d.msg(seq) === MsgKind.MsgNone) {
        return `${node} ignores a stale timer: ${timerName(d.result(seq))}${d.txn(seq) !== 0n ? ` for txn ${d.txn(seq)}` : ""}, the payment has moved on`;
      }
      const result = d.result(seq) === Result.ResultNone ? "" : (resultNames[d.result(seq)] ?? "");
      return `${node} ignores ${msgName(d.msg(seq))} ${result} from ${peer}`.replace("  ", " ");
    }

    case EventKind.EvSend:
      return `${node} sends ${messageLabel(d, seq)} to ${peer}`;
    case EventKind.EvDeliver:
      return `${node} receives ${msgName(d.msg(seq))} from ${peer}${suffix}`;
    case EventKind.EvDrop:
      return `network drops ${msgName(d.msg(seq))} from ${peer} to ${node}`;
    case EventKind.EvTimer:
      return `${node} timer fires: ${timerName(d.result(seq))}${d.txn(seq) !== 0n ? ` for txn ${d.txn(seq)}` : ""}`;
    case EventKind.EvCrash:
      return `${node} crashes${suffix}`;
    case EventKind.EvRestart:
      return `${node} restarts and recovers`;
    case EventKind.EvPartition:
      return `partition between ${node} and ${peer}${suffix}`;
    case EventKind.EvHeal:
      return `partition between ${node} and ${peer} heals`;
    case EventKind.EvClockJump:
      return `${node} clock jumps ${d.amount(seq)} ns`;
    case EventKind.EvPhase:
      return `phase: ${phaseNames[d.result(seq)] ?? d.result(seq)}`;
    case EventKind.EvViolation:
      return `violation of ${invariantName(d.result(seq))} at ${node}, txn ${d.txn(seq)}`;
    case EventKind.EvEnd:
      return `end of run, state hash ${d.account(seq).toString(16).padStart(16, "0")}`;
    default:
      return kindName(d.kind(seq));
  }
}
