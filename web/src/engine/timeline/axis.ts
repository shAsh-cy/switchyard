import { Duration } from "../../gen/constants.ts";

/** One labelled tick of the time axis. */
export interface Tick {
  /** Virtual time in nanoseconds, a whole multiple of the step. */
  readonly ns: number;
  readonly label: string;
}

const MANTISSAS = [1, 2, 5] as const;

/** The smallest round step (1, 2, or 5 times a power of ten nanoseconds) at least `rawNs`. */
export function niceStep(rawNs: number): number {
  const raw = Math.max(1, rawNs);
  let decade = 10 ** Math.floor(Math.log10(raw));
  for (;;) {
    for (const m of MANTISSAS) {
      if (m * decade >= raw) return m * decade;
    }
    decade *= 10;
  }
}

interface Unit {
  readonly ns: number;
  readonly suffix: string;
}

const UNITS: readonly Unit[] = [
  { ns: Duration.Second, suffix: "s" },
  { ns: Duration.Millisecond, suffix: "ms" },
  { ns: Duration.Microsecond, suffix: "us" },
  { ns: Duration.Nanosecond, suffix: "ns" },
];

/** The suffix of the unit labels of a window reaching `maxNs` are in: "s", "ms", "us", or "ns". */
export function unitSuffix(maxNs: number): string {
  return unitFor(maxNs).suffix;
}

/** The unit for labels of a window that reaches `maxNs`: the largest unit not above it. */
function unitFor(maxNs: number): Unit {
  const abs = Math.abs(maxNs);
  return UNITS.find((u) => abs >= u.ns) ?? { ns: Duration.Nanosecond, suffix: "ns" };
}

/** Decimals needed so that multiples of `step` print differently in `unit`. */
function decimalsFor(stepNs: number, unit: Unit): number {
  const inUnit = stepNs / unit.ns;
  return inUnit >= 1 ? 0 : Math.max(0, -Math.floor(Math.log10(inUnit) + 1e-9));
}

/**
 * Formats a time for a ruler whose ticks are `stepNs` apart and whose
 * largest value is `maxNs`. Every multiple of the step gets a distinct label,
 * because the label carries as many decimals as the step needs.
 */
export function formatAxisTime(ns: number, stepNs: number, maxNs: number = ns): string {
  const unit = unitFor(Math.max(Math.abs(ns), Math.abs(maxNs)));
  const decimals = decimalsFor(stepNs, unit);
  return `${(ns / unit.ns).toFixed(decimals)} ${unit.suffix}`;
}

/**
 * Formats a point in time, such as the playhead, in the unit a ruler
 * reaching `maxNs` labels its ticks in, to a thousandth of that unit:
 * "0.359 s" beside ticks in seconds, "46.346 ms" beside ticks in
 * milliseconds.
 */
export function formatAxisPoint(ns: number, maxNs: number = ns): string {
  const unit = unitFor(Math.max(Math.abs(ns), Math.abs(maxNs)));
  return `${(ns / unit.ns).toFixed(3)} ${unit.suffix}`;
}

/** Formats a length of time to about two significant digits: "2.0 s", "0.45 s", "36 ms", "4.2 ms". */
export function formatSpan(ns: number): string {
  const unit = unitFor(ns);
  const v = ns / unit.ns;
  // Hundreds of milliseconds read in seconds, as the ruler does.
  if (unit.ns === Duration.Millisecond && v >= 100) return `${(ns / Duration.Second).toFixed(2)} s`;
  return `${v.toFixed(v >= 10 ? 0 : 1)} ${unit.suffix}`;
}

/** The next smaller round step: 5 to 2, 2 to 1, 1 to 0.5 of the decade. */
function smallerStep(step: number): number {
  const decade = 10 ** Math.floor(Math.log10(step) + 1e-9);
  const m = Math.round(step / decade);
  return m >= 5 ? 2 * decade : m >= 2 ? decade : decade / 2;
}

/**
 * Round ticks for the window [fromNs, toNs] with at least `minGapPx` between
 * neighbours at `nsPerPx`. Ticks are whole multiples of a 1-2-5 step, so
 * they never repeat and read as round numbers. When that leaves fewer than
 * `minTicks` ticks, the step shrinks through the 1-2-5 sequence while the
 * ticks stay at least `floorPx` apart, so a short window still gets a
 * readable ruler. Labels are in the unit for `unitMaxNs`, so the stretches
 * of an axis with breaks can share one unit.
 */
export function timeTicks(
  fromNs: number,
  toNs: number,
  nsPerPx: number,
  minGapPx: number,
  minTicks = 1,
  floorPx = minGapPx,
  unitMaxNs = toNs,
): { step: number; ticks: Tick[] } {
  let step = niceStep(nsPerPx * minGapPx);
  const ticks: Tick[] = [];
  if (!(toNs >= fromNs)) return { step, ticks };
  const count = (s: number) => Math.floor(toNs / s) - Math.ceil(fromNs / s) + 1;
  for (;;) {
    const next = smallerStep(step);
    if (count(step) >= minTicks || next / nsPerPx < floorPx || next < 1) break;
    step = next;
  }
  const first = Math.ceil(fromNs / step);
  const last = Math.floor(toNs / step);
  for (let i = first; i <= last; i++) {
    const ns = i * step;
    ticks.push({ ns, label: formatAxisTime(ns, step, unitMaxNs) });
  }
  return { step, ticks };
}
