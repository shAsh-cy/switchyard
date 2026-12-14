/** A figure for the evidence strip: a measured value, or a plain statement that it has not been measured. */
export type Figure = { readonly measured: true; readonly value: number } | { readonly measured: false };

export interface Evidence {
  /** Seeds the soak searched, when it found no violation. */
  readonly seedsClean: Figure;
  /** Events the soak simulated. */
  readonly events: Figure;
  /** Whether the soak found a violation, which the strip must say instead of a clean count. */
  readonly soakViolation: boolean;
  readonly mutationsCaught: number;
  readonly mutationsTotal: number;
  /** Every mutation of the table in its order, and whether a measured search caught it: one lamp each. */
  readonly mutations: readonly { readonly id: string; readonly caught: boolean }[];
  /** Where the numbers come from, for the strip's footnote. */
  readonly soakCommand: string | null;
  readonly mutationsCommand: string | null;
}

/** The shape of web/src/gen/soak.json; `result` is the JSON of `switchyard-sim search --json`. */
export interface SoakFile {
  readonly measured: boolean;
  readonly command: string | null;
  readonly result: unknown;
}

/** The parts of web/src/gen/mutations.json the strip reads. */
export interface MutationsFile {
  readonly measured: boolean;
  readonly command: string;
  readonly mutations: readonly { readonly id: string; readonly detected: number }[];
}

const NOT_MEASURED: Figure = { measured: false };

function count(o: Record<string, unknown>, key: string): Figure {
  const v = o[key];
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? { measured: true, value: v } : NOT_MEASURED;
}

/**
 * Reads the evidence strip's figures from the generated soak and mutation
 * reports. Nothing is typed by hand: a report that is not measured, or a
 * field that is missing, reads as "not yet measured".
 */
export function readEvidence(soak: SoakFile, mutations: MutationsFile): Evidence {
  const r = soak.measured && typeof soak.result === "object" && soak.result !== null ? (soak.result as Record<string, unknown>) : null;
  const violation = r?.violation !== null && r?.violation !== undefined;
  const lamps = mutations.mutations.map((m) => ({ id: m.id, caught: mutations.measured && m.detected > 0 }));
  const caught = lamps.filter((m) => m.caught).length;
  return {
    seedsClean: r === null || violation ? NOT_MEASURED : count(r, "seeds"),
    events: r === null ? NOT_MEASURED : count(r, "events"),
    soakViolation: violation,
    mutationsCaught: caught,
    mutationsTotal: mutations.mutations.length,
    mutations: lamps,
    soakCommand: soak.measured ? soak.command : null,
    mutationsCommand: mutations.measured ? mutations.command : null,
  };
}

/** Compact count for a stat: 1,234 then 12.3 thousand, 4.5 million, 6.7 billion. */
export function compactCount(n: number): { value: string; unit: string } {
  // [smallest count shown in the unit, size of the unit, name]
  const units: readonly [number, number, string][] = [
    [1e9, 1e9, "billion"],
    [1e6, 1e6, "million"],
    [1e4, 1e3, "thousand"],
  ];
  for (const [from, size, unit] of units) {
    if (n >= from) return { value: (n / size).toFixed(n / size >= 100 ? 0 : 1), unit };
  }
  return { value: Math.round(n).toLocaleString("en-US"), unit: "" };
}
