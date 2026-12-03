import raw from "../../gen/mutations.json";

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
