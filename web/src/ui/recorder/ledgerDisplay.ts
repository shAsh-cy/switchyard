import { accountBank, nodeName } from "../../engine/model/ids.ts";
import { formatDelta } from "../../engine/model/units.ts";
import { invariantName } from "../../engine/model/describe.ts";
import { InvariantID } from "../../gen/constants.ts";
import type { AccountRole } from "../../engine/payment/ledger.ts";
import type { ConservationStatus } from "../../engine/state/ledgerView.ts";

/** The smallest share of a full tip a non-zero drift gives the weighbridge, so any imbalance is visible. */
const MIN_FILL = 0.06;
/** How far the weighbridge's beam tips, in degrees, for a drift of a whole payment's amount. */
const MAX_TILT = 12;

/** The weighbridge's beam angle for a meter fraction (meterFraction): positive tips the customer money's pan down. */
export function beamTilt(fraction: number): number {
  return Math.max(-1, Math.min(1, fraction)) * MAX_TILT;
}

/** What the weighbridge reads, in words: level while money is conserved, else the amount created or destroyed. */
export function weighbridgeText(drift: bigint, status: ConservationStatus): string {
  const amount = `${withMinus(formatDelta(drift))}\u00a0INR`;
  if (status !== "unbalanced") return drift === 0n ? "Level: money conserved" : `Level: ${amount} in flight, not an imbalance`;
  if (drift === 0n) return "Tipped: the ledgers do not balance";
  return `Tipped: ${amount} ${drift > 0n ? "created" : "destroyed"}`;
}

/**
 * The weighbridge's words in the freeze-frame card's header, beside the card's own line that says what was created
 * or destroyed: the amount alone, so the whole reading fits beside the scale.
 */
export function weighbridgeShortText(drift: bigint, status: ConservationStatus): string {
  if (status !== "unbalanced" || drift === 0n) return weighbridgeText(drift, status);
  return `Tipped: ${withMinus(formatDelta(drift))}\u00a0INR`;
}

const DEBIT_ROLES = new Set<AccountRole>(["payer", "holds", "payable"]);

/** A bank's manifest: the payment's accounts it holds, in the order the money flows, and the side of the payment it is on. */
export interface Manifest<T> {
  readonly bank: number;
  /** "bank1". */
  readonly name: string;
  /** "debit side", "credit side", or "debit and credit sides" for a payment within one bank. */
  readonly side: string;
  readonly rows: readonly T[];
}

/** A payment's ledger rows as one manifest per bank, the payer's bank first, each with its customer's account first. */
export function manifests<T extends { readonly account: bigint; readonly roles: readonly AccountRole[] }>(rows: readonly T[]): Manifest<T>[] {
  const banks: number[] = [];
  for (const r of rows) if (!banks.includes(accountBank(r.account))) banks.push(accountBank(r.account));
  return banks.map((bank) => {
    const mine = rows.filter((r) => accountBank(r.account) === bank);
    const roles = mine.flatMap((r) => r.roles);
    const debit = roles.some((x) => DEBIT_ROLES.has(x));
    const credit = roles.some((x) => !DEBIT_ROLES.has(x));
    const side = debit && credit ? "debit and credit sides" : debit ? "debit side" : "credit side";
    return { bank, name: nodeName(bank), side, rows: customersFirst(mine) };
  });
}

/**
 * How far the weighbridge tips, from -1 (fully to the left) to 1 (fully to the
 * right), for a drift measured against a reference amount (the largest
 * payment). A drift beyond the reference tips it fully; a non-zero drift
 * never tips it less than MIN_FILL; without a reference the drift is its own
 * scale.
 */
export function meterFraction(drift: bigint, reference: bigint): number {
  if (drift === 0n) return 0;
  const abs = drift < 0n ? -drift : drift;
  const ref = reference > 0n ? reference : abs;
  const f = Math.min(1, Number((abs * 1000n) / ref) / 1000);
  return (drift < 0n ? -1 : 1) * Math.max(MIN_FILL, f);
}

/** The label of the button that shows the accounts outside the payment, or null when there are none. */
export function otherAccountsLabel(count: number, shown: boolean): string | null {
  if (count <= 0) return null;
  const noun = count === 1 ? "account" : "accounts";
  return `${shown ? "Hide" : "Show"} the other ${count} ${noun}`;
}

/** Payments that have not reached a terminal state, in words. */
export function inFlightText(open: number): string {
  return open === 1 ? "1 payment still in flight" : `${open} payments still in flight`;
}

/** The conservation lines that must be zero once every payment is terminal (I7), as the ledger names them. */
export const DRIFT_LINE = "Customer + holds − initial";
export const GAP_LINE = "Payables + receivables";

/**
 * The note under the conservation totals. It says that both lines must be
 * zero once every payment is terminal (I7), and, when every payment is
 * terminal and one is not zero, which one. After a violation of another
 * invariant the run has stopped there, before I7 was checked: the note
 * states the imbalance and where the run stopped instead of what I7 asks.
 */
export function conservationNote(drift: bigint, gap: bigint, open: number, stoppedAt: number | null = null): string {
  if (stoppedAt !== null && stoppedAt !== InvariantID.InvI7) {
    const off = [
      drift !== 0n ? `${DRIFT_LINE} is off by ${withMinus(formatDelta(drift))}\u00a0INR` : null,
      gap !== 0n ? `${GAP_LINE} is off by ${withMinus(formatDelta(gap))}\u00a0INR` : null,
    ].filter((x) => x !== null);
    const books = off.length === 0 ? "Both lines above are zero." : `${off.join("; ")}.`;
    return `${books} The run stopped at ${invariantName(stoppedAt)}, the violated invariant, so I7 was not checked.`;
  }
  if (open > 0) return "Both lines above must be zero once every payment is terminal (I7).";
  const off = [drift !== 0n ? DRIFT_LINE : null, gap !== 0n ? GAP_LINE : null].filter((s) => s !== null);
  if (off.length === 0) return "Every payment is terminal, and both lines above are zero (I7).";
  const which = off.length === 2 ? "Neither line is" : `${off[0] ?? ""} is not`;
  return `Every payment is terminal, so both lines above must be zero (I7). ${which}.`;
}

/** A row of a payment's ledger: an account, the role it plays, and whether the current event posted to it. */
interface RoleRow {
  readonly account: bigint;
  readonly role: string;
  readonly touched: boolean;
}

/**
 * Rows of a payment's ledger with one row per account: an account that
 * plays two roles (a payment from an account to itself is payer and payee)
 * is listed once, with both roles, instead of twice with the same balance
 * and change, which would read as a double count.
 */
export function mergeByAccount<T extends RoleRow>(rows: readonly T[]): (T & { readonly roles: readonly T["role"][] })[] {
  const out: (T & { readonly roles: readonly T["role"][] })[] = [];
  for (const r of rows) {
    const i = out.findIndex((o) => o.account === r.account);
    const prev = out[i];
    if (prev === undefined) out.push({ ...r, roles: [r.role] });
    else out[i] = { ...prev, roles: [...prev.roles, r.role], touched: prev.touched || r.touched };
  }
  return out;
}

/** Roles in words: "payer", or "payer and payee". */
export function rolesText<R extends string>(roles: readonly R[], words: Readonly<Record<R, string>>): string {
  const w = roles.map((r) => words[r]);
  return w.length <= 1 ? (w[0] ?? "") : `${w.slice(0, -1).join(", ")} and ${w.at(-1) ?? ""}`;
}

/** An amount as the ledger shows it: a negative with the minus sign (U+2212), as wide as the plus. */
export function withMinus(amount: string): string {
  return amount.startsWith("-") ? `−${amount.slice(1)}` : amount;
}

/**
 * A payment's ledger rows with the payer's and the payee's accounts first, then the banks' own accounts in the order
 * the money flows, so a capped inspector shows the customers before it cuts.
 */
export function customersFirst<T extends { readonly roles: readonly string[] }>(rows: readonly T[]): T[] {
  const rank = (r: T) => (r.roles.includes("payer") || r.roles.includes("payee") ? 0 : 1);
  return [...rows].sort((a, b) => rank(a) - rank(b));
}
