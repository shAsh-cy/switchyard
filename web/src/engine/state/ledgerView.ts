import { AccountKind, AcctHolds, AcctPayable, AcctReceivable, EventKind, SwitchState } from "../../gen/constants.ts";
import type { TraceDecoder } from "../trace/decoder.ts";
import { accountBank, accountKind, accountLabel, newAccountID } from "../model/ids.ts";
import { summarizeLedger, type LedgerSummary, type ReplayState } from "./replay.ts";

export interface LedgerRow {
  readonly account: bigint;
  readonly label: string;
  readonly kind: AccountKind;
  readonly balance: bigint;
  /** Change made by the event at the playhead, 0 if it did not touch the account. */
  readonly delta: bigint;
  /** Account of the selected payment's payer or payee. */
  readonly inTxn: boolean;
}

/** Ledger rows sorted by bank then account number, without funding accounts. */
export function ledgerRows(state: ReplayState, d: TraceDecoder, seq: number, txn: bigint | null): LedgerRow[] {
  let from = 0n;
  let to = 0n;
  let amount = 0n;
  if (seq >= 1 && seq <= d.length && d.kind(seq) === EventKind.EvPosting) {
    from = d.account(seq);
    to = d.account2(seq);
    amount = d.amount(seq);
  }
  const t = txn === null ? undefined : state.txns.get(txn);
  return [...state.balances.entries()]
    .filter(([a]) => accountKind(a) !== AccountKind.KindFunding)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([account, balance]) => ({
      account,
      label: accountLabel(account),
      kind: accountKind(account),
      balance,
      delta: account === from ? -amount : account === to ? amount : 0n,
      inTxn: t !== undefined && (account === t.payer || account === t.payee || (accountBank(account) === t.remitter && accountKind(account) === AccountKind.KindHolds)),
    }));
}

/** The part an account plays in the selected payment. */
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
 * The accounts of one payment with their balances at the playhead and what
 * the payment has moved in or out of them so far: payer and holds at the
 * remitter, payable at the remitter, receivable and payee at the
 * beneficiary, in the order the money flows. Null until the trace records
 * the payment's Pay message.
 */
export function paymentLedger(state: ReplayState, d: TraceDecoder, events: readonly number[], seq: number, txn: bigint): PaymentLedgerRow[] | null {
  const t = state.txns.get(txn);
  if (t === undefined || t.payer === 0n) return null;
  const accounts: [bigint, AccountRole][] = [
    [t.payer, "payer"],
    [newAccountID(t.remitter, BigInt(AcctHolds)), "holds"],
    [newAccountID(t.remitter, BigInt(AcctPayable)), "payable"],
    [newAccountID(t.beneficiary, BigInt(AcctReceivable)), "receivable"],
    [t.payee, "payee"],
  ];
  const change = new Map<bigint, bigint>();
  for (const s of events) {
    if (s > seq) break;
    if (d.kind(s) !== EventKind.EvPosting) continue;
    const a = d.amount(s);
    change.set(d.account(s), (change.get(d.account(s)) ?? 0n) - a);
    change.set(d.account2(s), (change.get(d.account2(s)) ?? 0n) + a);
  }
  const posted = seq >= 1 && seq <= d.length && d.kind(seq) === EventKind.EvPosting && d.txn(seq) === txn;
  return accounts.map(([account, role]) => ({
    account,
    label: accountLabel(account),
    role,
    balance: state.balances.get(account) ?? 0n,
    change: change.get(account) ?? 0n,
    touched: posted && (d.account(seq) === account || d.account2(seq) === account),
  }));
}

const terminal = new Set<number>([SwitchState.SwitchCompleted, SwitchState.SwitchFailed, SwitchState.SwitchReversed]);

export type ConservationStatus = "balanced" | "in-flight" | "unbalanced";

export interface Conservation {
  readonly status: ConservationStatus;
  readonly summary: LedgerSummary;
  readonly openPayments: number;
}

/**
 * Status for the conservation meter. Customer money plus holds may differ
 * from the initial total while payments are in flight; once every payment is
 * terminal both the drift and the settlement gap must be zero (I7).
 */
export function conservation(state: ReplayState): Conservation {
  const summary = summarizeLedger(state);
  let open = 0;
  for (const t of state.txns.values()) {
    if (!terminal.has(t.switchState)) open++;
  }
  const off = summary.trialBalance !== 0n || summary.customerDrift !== 0n || summary.settlementGap !== 0n;
  let status: ConservationStatus = "balanced";
  if (summary.trialBalance !== 0n || (off && open === 0)) status = "unbalanced";
  else if (off) status = "in-flight";
  return { status, summary, openPayments: open };
}
