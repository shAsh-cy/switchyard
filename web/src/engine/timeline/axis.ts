import { Duration } from "../../gen/constants.ts";

/** One labelled tick of the time axis. */
export interface Tick {
  /** Virtual time in nanoseconds: a whole multiple of the step, or an instant the axis draws as a segment of its own. */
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

/** The finest tick step a ruler reaching `maxNs` labels: a thousandth of its unit, three decimals. */
export function finestStep(maxNs: number): number {
  return unitFor(maxNs).ns / 1000;
}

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

/**
 * Formats a length of time in the unit a ruler reaching `maxNs` labels its
 * ticks in, to three significant digits and at most three decimals, so it
 * reads against the ruler and the playhead: "1.02 s", "0.377 s", "0.003 s"
 * beside ticks in seconds; "35.2 ms" beside ticks in milliseconds.
 */
export function formatAxisSpan(ns: number, maxNs: number): string {
  const unit = unitFor(maxNs);
  const v = Math.abs(ns) / unit.ns;
  const decimals = v === 0 ? 0 : Math.max(0, Math.min(3, 2 - Math.floor(Math.log10(v) + 1e-9)));
  return `${(ns / unit.ns).toFixed(decimals)} ${unit.suffix}`;
}

/** Formats a length of time to about two significant digits: "2.0 s", "0.45 s", "36 ms", "4.2 ms". */
export function formatSpan(ns: number): string {
  const unit = unitFor(ns);
  const v = ns / unit.ns;
  // Hundreds of milliseconds read in seconds, as the ruler does.
  if (unit.ns === Duration.Millisecond && v >= 100) return `${(ns / Duration.Second).toFixed(2)} s`;
  return `${v.toFixed(v >= 10 ? 0 : 1)} ${unit.suffix}`;
}

/**
 * Formats lengths of time that are read side by side, such as the notes
 * under an axis's breaks, in one unit and with one number of decimals:
 * enough for the shortest to show two significant digits, at most three.
 * "2.00 s" and "0.98 s"; "0.033 s" and "2.900 s"; "36 ms" and "4.2 ms" read
 * "36.0 ms" and "4.2 ms".
 */
export function formatSpans(ns: readonly number[], maxNs?: number): string[] {
  if (ns.length === 0) return [];
  const longest = Math.max(...ns);
  const shortest = Math.max(1, Math.min(...ns));
  // In the ruler's unit when there is a ruler; else hundreds of milliseconds read in seconds, as the ruler does.
  const unit = maxNs !== undefined ? unitFor(maxNs) : longest >= 100 * Duration.Millisecond ? UNITS[0] : unitFor(longest);
  const u = unit ?? { ns: Duration.Second, suffix: "s" };
  const decimals = Math.max(0, Math.min(3, 1 - Math.floor(Math.log10(shortest / u.ns) + 1e-9)));
  return ns.map((x) => `${(x / u.ns).toFixed(decimals)} ${u.suffix}`);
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
 * readable ruler. When no multiple of such a step falls in the window, it
 * gets one tick at a step down to half its length, so the tick is as round
 * as the window allows ("2.3" in 2.22 to 2.36), and none when even that
 * finds no multiple. Labels are in the unit for `unitMaxNs`, so the stretches
 * of an axis with breaks can share one unit. No step is finer than
 * `minStep`, so one ruler never needs more decimals than it can show.
 */
export function timeTicks(
  fromNs: number,
  toNs: number,
  nsPerPx: number,
  minGapPx: number,
  minTicks = 1,
  floorPx = minGapPx,
  unitMaxNs = toNs,
  minStep = 1,
): { step: number; ticks: Tick[] } {
  let step = Math.max(minStep, niceStep(nsPerPx * minGapPx));
  const ticks: Tick[] = [];
  if (!(toNs >= fromNs)) return { step, ticks };
  const count = (s: number) => Math.floor(toNs / s) - Math.ceil(fromNs / s) + 1;
  for (;;) {
    const next = smallerStep(step);
    if (count(step) >= minTicks || next / nsPerPx < floorPx || next < Math.max(1, minStep)) break;
    step = next;
  }
  // None at the floor: one tick, at the coarsest step down to half the window that has a multiple in it.
  const half = (toNs - fromNs) / 2;
  while (count(step) === 0 && smallerStep(step) >= Math.max(half, minStep, 1)) step = smallerStep(step);
  let first = Math.ceil(fromNs / step);
  let last = Math.floor(toNs / step);
  if (step / nsPerPx < floorPx) first = last = Math.round((fromNs + toNs) / 2 / step);
  for (let i = first; i <= last; i++) {
    const ns = i * step;
    ticks.push({ ns, label: formatAxisTime(ns, step, unitMaxNs) });
  }
  return { step, ticks };
}
