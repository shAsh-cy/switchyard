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

/** A unit virtual time is written in: its length in nanoseconds and its suffix. */
export interface TimeUnit {
  readonly ns: number;
  readonly suffix: string;
}

const NANOSECONDS: TimeUnit = { ns: Duration.Nanosecond, suffix: "ns" };
const TIME_UNITS: readonly TimeUnit[] = [
  { ns: Duration.Second, suffix: "s" },
  { ns: Duration.Millisecond, suffix: "ms" },
  { ns: Duration.Microsecond, suffix: "us" },
  NANOSECONDS,
];

/** The unit for times up to `maxNs`: the largest unit not above it, nanoseconds below one. */
export function timeUnit(maxNs: number): TimeUnit {
  const abs = Math.abs(maxNs);
  return TIME_UNITS.find((u) => abs >= u.ns) ?? NANOSECONDS;
}

/**
 * Writes virtual nanoseconds in `unit` with `decimals` decimals: "1.500 ms". Every time the app shows, on the
 * timeline's ruler, its playhead and notes, and in the views' text, is written by this one function.
 */
export function formatTimeIn(ns: number, unit: TimeUnit, decimals: number): string {
  return `${(ns / unit.ns).toFixed(decimals)} ${unit.suffix}`;
}

/** Formats virtual nanoseconds with a unit chosen for legibility. */
export function formatTimeNs(ns: number): string {
  const unit = timeUnit(ns);
  return formatTimeIn(ns, unit, unit.ns >= Duration.Millisecond ? 3 : unit.ns === Duration.Microsecond ? 1 : 0);
}
