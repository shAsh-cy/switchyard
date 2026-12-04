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
