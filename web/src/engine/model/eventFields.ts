import { EventKind, phaseNames, reasonNames, resultNames, statusNames, timerNames } from "../../gen/constants.ts";
import type { TraceDecoder } from "../trace/decoder.ts";
import { flagNames, invariantName, kindName, msgName, stateName } from "./describe.ts";
import { accountLabel, msgStep, nodeName } from "./ids.ts";
import { formatPaise, formatTimeNs } from "./units.ts";
import { formatAxisPoint } from "../timeline/axis.ts";

export type FieldRow = readonly [label: string, value: string];

const hex = (v: bigint) => `0x${v.toString(16)}`;

/**
 * The fields of one record, named and decoded as TRACE_FORMAT.md describes
 * for its kind. With `unitMaxNs` (the run's end) the time is in the unit of
 * the time axis, as everywhere else in the recorder.
 */
export function eventFields(d: TraceDecoder, seq: number, unitMaxNs?: number): FieldRow[] {
  const e = d.event(seq);
  const rows: FieldRow[] = [
    ["seq", String(seq)],
    ["time", `${unitMaxNs === undefined ? formatTimeNs(d.timeNs(seq)) : formatAxisPoint(d.timeNs(seq), unitMaxNs)} (${e.time.toString()} ns)`],
    ["kind", kindName(e.kind)],
    ["cause", e.cause === 0n ? "root" : `#${e.cause.toString()}`],
  ];
  const node = nodeName(e.node);
  const peer = nodeName(e.peer);
  switch (e.kind) {
    case EventKind.EvTransition:
      rows.push(["actor", node], ["txn", e.txn.toString()], ["from", stateName(e.stateFrom)], ["to", stateName(e.stateTo)]);
      break;
    case EventKind.EvPosting:
      rows.push(
        ["bank", node],
        ["request", msgName(e.msg)],
        ["txn", e.txn.toString()],
        ["amount", `${formatPaise(e.amount)} INR`],
        ["from account", `${accountLabel(e.account)} (${hex(e.account)})`],
        ["to account", `${accountLabel(e.account2)} (${hex(e.account2)})`],
      );
      break;
    case EventKind.EvSend:
    case EventKind.EvDeliver:
    case EventKind.EvDrop:
    case EventKind.EvIgnored: {
      const sending = e.kind === EventKind.EvSend;
      rows.push(
        [sending ? "sender" : e.kind === EventKind.EvDrop ? "intended receiver" : "receiver", node],
        [sending ? "receiver" : "sender", peer],
        ["message", msgName(e.msg)],
        ["msg id", `${hex(e.msgId)} (step ${msgStep(e.msgId)})`],
        ["txn", e.txn.toString()],
      );
      if (sending) {
        if (e.amount !== 0n) rows.push(["amount", `${formatPaise(e.amount)} INR`]);
        if (e.account !== 0n) rows.push(["account", hex(e.account)], ["account2", hex(e.account2)]);
        if (e.result !== 0) rows.push(["result", resultNames[e.result] ?? String(e.result)]);
        if (e.stateFrom !== 0) rows.push(["reason", reasonNames[e.stateFrom] ?? String(e.stateFrom)]);
        if (e.stateTo !== 0) rows.push(["status", statusNames[e.stateTo] ?? String(e.stateTo)]);
      }
      if (e.kind === EventKind.EvIgnored) rows.push(["result", resultNames[e.result] ?? String(e.result)]);
      break;
    }
    case EventKind.EvTimer:
      rows.push(["actor", node], ["txn", e.txn.toString()], ["timer", timerNames[e.result] ?? String(e.result)]);
      break;
    case EventKind.EvCrash:
    case EventKind.EvRestart:
    case EventKind.EvClockJump:
      rows.push(["node", node]);
      if (e.kind === EventKind.EvClockJump) rows.push(["jump", `${e.amount.toString()} ns`]);
      break;
    case EventKind.EvPartition:
    case EventKind.EvHeal:
      rows.push(["from", node], ["to", peer]);
      break;
    case EventKind.EvPhase:
      rows.push(["phase", phaseNames[e.result] ?? String(e.result)]);
      break;
    case EventKind.EvViolation:
      rows.push(["invariant", invariantName(e.result)], ["node", node], ["txn", e.txn.toString()], ["amount", `${formatPaise(e.amount)} INR`]);
      break;
    case EventKind.EvEnd:
      rows.push(["state hash", e.account.toString(16).padStart(16, "0")]);
      break;
    default:
      break;
  }
  const flags = flagNames(e.flags);
  if (flags.length > 0) rows.push(["flags", flags.join(", ")]);
  return rows;
}
