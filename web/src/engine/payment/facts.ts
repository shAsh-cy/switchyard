import { EventKind, MsgKind, NodeID } from "../../gen/constants.ts";
import { accountBank, nodeName } from "../model/ids.ts";
import type { TraceDecoder } from "../trace/decoder.ts";
import type { Link, Station } from "./types.ts";

/**
 * What the trace records about a payment, read from its first Pay message.
 * The one source of a payment's amount, accounts, and banks: the payment's
 * model, its stations, its ledger, and its captions all read it.
 */
export interface PaymentFacts {
  readonly txn: bigint;
  /** The event that sent the Pay. */
  readonly pay: number;
  readonly amount: bigint;
  readonly payer: bigint;
  readonly payee: bigint;
  /** NodeID of the payer's bank. */
  readonly remitter: number;
  /** NodeID of the payee's bank. */
  readonly beneficiary: number;
}

/** The payment's amount and accounts from its first recorded Pay message, or null when the trace has none. */
export function paymentFacts(d: TraceDecoder, events: readonly number[], txn: bigint): PaymentFacts | null {
  for (const s of events) {
    if (d.kind(s) === EventKind.EvSend && d.msg(s) === MsgKind.MsgPay) {
      const payer = d.account(s);
      const payee = d.account2(s);
      return { txn, pay: s, amount: d.amount(s), payer, payee, remitter: accountBank(payer), beneficiary: accountBank(payee) };
    }
  }
  return null;
}

/**
 * The actors a payment involves: the client, the PSP, the switch, then its
 * banks in bank order, so a bank keeps its place whichever side of the
 * payment it is on; the role says which. Without facts every one of the
 * run's `bankCount` banks is a station. The switch and the client have no
 * role: their names say it.
 */
export function paymentStations(f: PaymentFacts | null, bankCount: number): Station[] {
  const out: Station[] = [
    { node: NodeID.NodeClient, name: "client", role: "" },
    { node: NodeID.NodePSP, name: "psp", role: "payer PSP" },
    { node: NodeID.NodeSwitch, name: "switch", role: "" },
  ];
  if (f === null) {
    for (let i = 0; i < bankCount; i++) out.push(bank(NodeID.FirstBank + i, "bank"));
  } else if (f.remitter === f.beneficiary) {
    out.push(bank(f.remitter, "payer and payee bank"));
  } else {
    const banks = [bank(f.remitter, "payer bank"), bank(f.beneficiary, "payee bank")];
    out.push(...banks.sort((a, b) => a.node - b.node));
  }
  return out;
}

function bank(node: number, role: string): Station {
  return { node, name: nodeName(node), role };
}

/**
 * What happens to a payment's stations while it is open, between its first
 * and its last event: their crashes, restarts, and clock jumps, and the
 * partitions and heals of the links between them. The story's steps and
 * the yard's frames both take these events from here, so every step the
 * caption tells has a frame of the yard, and the yard draws every one.
 */
export function environmentOf(d: TraceDecoder, events: readonly number[], stations: ReadonlySet<number>, links: readonly Link[]): number[] {
  const joined = (a: number, b: number) => links.some((l) => (l.up === a && l.down === b) || (l.up === b && l.down === a));
  const out: number[] = [];
  const first = events[0] ?? 1;
  const last = events.at(-1) ?? 0;
  for (let s = first; s <= last; s++) {
    const k = d.kind(s);
    if (!stations.has(d.node(s))) continue;
    if (k === EventKind.EvCrash || k === EventKind.EvRestart || k === EventKind.EvClockJump) out.push(s);
    else if ((k === EventKind.EvPartition || k === EventKind.EvHeal) && joined(d.node(s), d.peer(s))) out.push(s);
  }
  return out;
}
