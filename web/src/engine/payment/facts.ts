import { EventKind, MsgKind } from "../../gen/constants.ts";
import { accountBank } from "../model/ids.ts";
import type { TraceDecoder } from "../trace/decoder.ts";

/** What the trace records about a payment, read from its first Pay message. */
export interface PaymentFacts {
  readonly txn: bigint;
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
      return { txn, amount: d.amount(s), payer, payee, remitter: accountBank(payer), beneficiary: accountBank(payee) };
    }
  }
  return null;
}
