import { AcctHolds, AcctPayable, AcctReceivable, EventKind } from "../../gen/constants.ts";
import { accountLabel, newAccountID } from "../model/ids.ts";
import type { ReplayState } from "../state/replay.ts";
import type { TraceDecoder } from "../trace/decoder.ts";
import type { PaymentFacts } from "./facts.ts";

/** The part an account plays in a payment. */
export type AccountRole = "payer" | "payee" | "holds" | "payable" | "receivable";

export interface PaymentLedgerRow {
  readonly account: bigint;
  readonly label: string;
  readonly role: AccountRole;
  readonly balance: bigint;
  /** Net change made by this payment's postings from its start up to the playhead. */
  readonly change: bigint;
  /** Whether the event at the playhead posted to this account. */
  readonly touched: boolean;
}

/**
 * The accounts of one payment with their balances after event `seq` and
 * what the payment has moved in or out of them so far: payer and holds at
 * the remitter, payable at the remitter, receivable and payee at the
 * beneficiary, in the order the money flows. The accounts come from the
 * payment's facts; null before its Pay is sent.
 */
export function paymentLedger(state: ReplayState, d: TraceDecoder, events: readonly number[], seq: number, f: PaymentFacts): PaymentLedgerRow[] | null {
  if (seq < f.pay) return null;
  const accounts: [bigint, AccountRole][] = [
    [f.payer, "payer"],
    [newAccountID(f.remitter, BigInt(AcctHolds)), "holds"],
    [newAccountID(f.remitter, BigInt(AcctPayable)), "payable"],
    [newAccountID(f.beneficiary, BigInt(AcctReceivable)), "receivable"],
    [f.payee, "payee"],
  ];
  const change = new Map<bigint, bigint>();
  for (const s of events) {
    if (s > seq) break;
    if (d.kind(s) !== EventKind.EvPosting) continue;
    const a = d.amount(s);
    change.set(d.account(s), (change.get(d.account(s)) ?? 0n) - a);
    change.set(d.account2(s), (change.get(d.account2(s)) ?? 0n) + a);
  }
  const posted = seq >= 1 && seq <= d.length && d.kind(seq) === EventKind.EvPosting && d.txn(seq) === f.txn;
  return accounts.map(([account, role]) => ({
    account,
    label: accountLabel(account),
    role,
    balance: state.balances.get(account) ?? 0n,
    change: change.get(account) ?? 0n,
    touched: posted && (d.account(seq) === account || d.account2(seq) === account),
  }));
}
