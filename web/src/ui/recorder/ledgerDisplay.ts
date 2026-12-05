/** The smallest share of the meter's half width a non-zero drift fills, so any imbalance is visible. */
const MIN_FILL = 0.06;

/**
 * Where the conservation meter's bar ends, from -1 (full left) to 1 (full
 * right), for a drift measured against a reference amount (the largest
 * payment). A drift beyond the reference fills the side; a non-zero drift
 * never draws thinner than MIN_FILL; without a reference the drift is its own
 * scale.
 */
export function meterFraction(drift: bigint, reference: bigint): number {
  if (drift === 0n) return 0;
  const abs = drift < 0n ? -drift : drift;
  const ref = reference > 0n ? reference : abs;
  const f = Math.min(1, Number((abs * 1000n) / ref) / 1000);
  return (drift < 0n ? -1 : 1) * Math.max(MIN_FILL, f);
}

/**
 * The colour of a balance change: green for money in and red for money out
 * while the books balance. Once conservation is broken or an invariant has
 * fired, changes are neutral, since a green credit would read as good when
 * it may be the money that was created; the sign still shows the direction
 * and the conservation block names the violation.
 */
export function deltaColor(d: bigint, alarm: boolean): string | undefined {
  if (alarm || d === 0n) return undefined;
  return d > 0n ? "var(--ok)" : "var(--violation)";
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
