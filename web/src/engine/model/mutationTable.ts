import raw from "../../gen/mutations.json";
import type { Profile } from "../sim/params.ts";

/**
 * The fault profile every search of the table ran with: the simulator's
 * default, which `switchyard-sim mutation-table` uses. A row's example seed
 * reproduces its violation with this profile.
 */
export const MEASURED_PROFILE: Profile = "swarm";

/** One row of web/src/gen/mutations.json (written by `make mutation-table`). */
export interface MutationRow {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly expected: readonly string[];
  readonly diff: string;
  readonly detected: number;
  readonly searches: number;
  readonly median_seeds: number | null;
  readonly median_ms: number | null;
  /** Times each invariant fired; invariants that never fired are absent. */
  readonly fired: Readonly<Partial<Record<string, number>>>;
  readonly example_seed: number | string | null;
}

export interface MutationTable {
  readonly measured: boolean;
  readonly generated_at: string | null;
  readonly commit: string | null;
  readonly command: string | null;
  readonly searches: number;
  readonly max_seeds: number;
  readonly timeout_ms: number;
  readonly mutations: readonly MutationRow[];
}

export const mutationTable: MutationTable = raw;

/**
 * The measured numbers for a row, or null when the table has not been
 * measured. Never fills in numbers that the table does not contain.
 */
export function measured(t: MutationTable, row: MutationRow): { detected: string; medianSeeds: string; medianMs: string } | null {
  if (!t.measured) return null;
  return {
    detected: `${row.detected} of ${row.searches}`,
    medianSeeds: row.median_seeds === null ? "none detected" : String(row.median_seeds),
    medianMs: row.median_ms === null ? "none detected" : `${row.median_ms} ms`,
  };
}

/** The invariants that caught a mutation in a measured table. */
export interface CaughtBy {
  /** For example "I3 in 15, I8 in 2 of 20 searches", or "none". */
  readonly text: string;
  /** Some invariant that fired is not one of the expected ones. */
  readonly unexpected: boolean;
}

const invariantNumber = (code: string) => Number(code.replace(/^I/, ""));

/**
 * The invariants that fired first in the detecting searches, in invariant
 * order with their counts, or null when the table has not been measured.
 */
export function caughtBy(t: MutationTable, row: MutationRow): CaughtBy | null {
  if (!t.measured) return null;
  const fired = Object.entries(row.fired)
    .filter((e): e is [string, number] => e[1] !== undefined && e[1] > 0)
    .sort((a, b) => invariantNumber(a[0]) - invariantNumber(b[0]));
  if (fired.length === 0) return { text: "none", unexpected: false };
  return {
    text: `${fired.map(([code, n]) => `${code} in ${String(n)}`).join(", ")} of ${String(row.searches)} searches`,
    unexpected: fired.some(([code]) => !row.expected.includes(code)),
  };
}
