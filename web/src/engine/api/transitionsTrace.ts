import { EventKind, NodeID, SwitchState, stateNames } from "../../gen/constants.ts";
import { TraceWriter, emptyRecord } from "../trace/writer.ts";
import type { Payment } from "./sandbox.ts";

const SANDBOX_BANKS = 3;

const switchCodeByName = new Map<string, number>(
  Object.values(SwitchState)
    .filter((code) => code !== 0)
    .map((code) => [stateNames[code] ?? "", code]),
);

/** Parses "txn_" plus 16 hex digits. */
export function paymentTxn(id: string): bigint {
  const m = /^txn_([0-9a-f]{16})$/.exec(id);
  return m?.[1] === undefined ? 0n : BigInt(`0x${m[1]}`);
}

/**
 * Encodes a payment's transition history as a trace of switch Transition
 * events, so the recorder's timeline component can draw it. Only what the API
 * returned is encoded: no messages are invented.
 */
export function transitionsTrace(p: Payment): ArrayBuffer {
  const w = new TraceWriter({ seed: 0n, mutationBits: 0n, profileDigest: 0n, nodeCount: NodeID.FirstBank + SANDBOX_BANKS, bankCount: SANDBOX_BANKS });
  const created = Date.parse(p.created_at);
  const txn = paymentTxn(p.id);
  let from = 0;
  let prevSeq = 0;
  for (const t of p.transitions) {
    const to = switchCodeByName.get(t.state) ?? 0;
    const at = Date.parse(t.at);
    const ns = BigInt(Math.max(0, Math.round((Number.isNaN(at) || Number.isNaN(created) ? 0 : at - created) * 1e6)));
    prevSeq = w.push({
      ...emptyRecord,
      kind: EventKind.EvTransition,
      node: NodeID.NodeSwitch,
      txn,
      time: ns,
      cause: BigInt(prevSeq),
      stateFrom: from,
      stateTo: to,
      amount: BigInt(p.amount),
    });
    from = to;
  }
  return w.finish();
}
