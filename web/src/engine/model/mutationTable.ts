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
