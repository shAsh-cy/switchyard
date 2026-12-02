import { AccountKind, EventKind, SwitchState } from "../../gen/constants.ts";
import type { TraceDecoder } from "../trace/decoder.ts";
import { accountBank, accountKind, accountLabel } from "../model/ids.ts";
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
