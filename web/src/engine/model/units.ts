import { Duration } from "../../gen/constants.ts";

const PAISE_PER_RUPEE = 100n;

/** Formats paise as rupees with two decimals and thousands separators: "1,234.50". */
export function formatPaise(paise: bigint): string {
  const negative = paise < 0n;
  const abs = negative ? -paise : paise;
  const rupees = (abs / PAISE_PER_RUPEE).toString();
  const fraction = (abs % PAISE_PER_RUPEE).toString().padStart(2, "0");
  const grouped = rupees.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${negative ? "-" : ""}${grouped}.${fraction}`;
}

/**
 * Reformats the rupee amounts in a sentence written elsewhere (the Go
 * checker's violation detail, "105312.23 INR") as formatPaise does, so the
 * same amount reads the same everywhere: "105,312.23 INR".
 */
export function formatAmountsIn(text: string): string {
  return text.replace(/(-?)(\d+)\.(\d{2}) INR/g, (_, sign: string, rupees: string, fraction: string) => {
    const paise = BigInt(rupees) * PAISE_PER_RUPEE + BigInt(fraction);
    return `${formatPaise(sign === "-" ? -paise : paise)} INR`;
  });
}

/** Formats a signed change: "+500.00", "-500.00", "0.00". */
export function formatDelta(paise: bigint): string {
  return paise > 0n ? `+${formatPaise(paise)}` : formatPaise(paise);
}

/** Formats virtual nanoseconds with a unit chosen for legibility. */
export function formatTimeNs(ns: number): string {
  const abs = Math.abs(ns);
  if (abs >= Duration.Second) {
    return `${(ns / Duration.Second).toFixed(3)} s`;
  }
  if (abs >= Duration.Millisecond) {
    return `${(ns / Duration.Millisecond).toFixed(3)} ms`;
  }
  if (abs >= Duration.Microsecond) {
    return `${(ns / Duration.Microsecond).toFixed(1)} us`;
  }
  return `${ns} ns`;
}
