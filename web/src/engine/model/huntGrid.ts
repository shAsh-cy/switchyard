import type { HuntLane } from "../sim/engine.ts";

/** What a cell of the hunt grid shows. */
export const Cell = {
  /** No seed of the cell has run yet. */
  Pending: 0,
  /** Every seed of the cell ran before the previous report. */
  Explored: 1,
  /** Some seed of the cell ran since the previous report. */
  Fresh: 2,
  /** The cell holds the worker's violating seed. */
  Found: 3,
} as const;
export type Cell = (typeof Cell)[keyof typeof Cell];

export interface GridRow {
  /** One value per cell, length `columns`. */
  readonly cells: Uint8Array;
  /** Fraction of the last explored cell that ran, 0 to 1, for a partial fill. */
  readonly lastFill: number;
  readonly lane: HuntLane;
}

export interface Grid {
  readonly rows: readonly GridRow[];
  readonly columns: number;
  /** Seeds per cell: 1, or a power of two once a worker has explored more seeds than there are cells. */
  readonly seedsPerCell: number;
}

/**
 * The smallest power of two of seeds per cell such that every worker's
 * explored seeds fit in `columns` cells. Doubling keeps earlier cells aligned
 * (a cell of 2s seeds is two cells of s), so the picture rescales without
 * reordering.
 */
export function seedsPerCell(lanes: readonly HuntLane[], columns: number): number {
  const most = lanes.reduce((m, l) => Math.max(m, l.explored), 0);
  let per = 1;
  while (most > per * columns) per *= 2;
  return per;
}

/**
 * Lays out a hunt's per-worker progress as a fixed number of cells per
 * worker, so the drawing costs the same however many seeds have run.
 * `previous` is the lanes of the report before, which marks fresh cells.
 */
export function huntGrid(lanes: readonly HuntLane[], previous: readonly HuntLane[] | undefined, columns: number): Grid {
  const cols = Math.max(1, Math.floor(columns));
  const per = seedsPerCell(lanes, cols);
  const rows = lanes.map((lane, i) => {
    const cells = new Uint8Array(cols);
    const before = previous?.[i]?.explored ?? 0;
    const full = Math.min(cols, Math.ceil(lane.explored / per));
    const freshFrom = Math.floor(Math.min(before, lane.explored) / per);
    for (let c = 0; c < full; c++) cells[c] = c >= freshFrom ? Cell.Fresh : Cell.Explored;
    if (lane.foundIndex !== null) {
      const c = Math.floor(lane.foundIndex / per);
      if (c < cols) cells[c] = Cell.Found;
    }
    const rest = lane.explored % per;
    return { cells, lastFill: rest === 0 ? 1 : rest / per, lane };
  });
  return { rows, columns: cols, seedsPerCell: per };
}

/** The seeds a worker runs, for its row label: "1, 5, 9, ..." or "bundled seeds". */
export function laneSeeds(lane: HuntLane): string {
  if (lane.first === null) return "bundled seeds";
  const s = lane.first;
  return `${s.toString()}, ${(s + lane.step).toString()}, ${(s + 2n * lane.step).toString()}, ...`;
}

/** The next seed a worker runs, or null when its seeds are not a stride. */
export function laneNext(lane: HuntLane): bigint | null {
  if (lane.first === null) return null;
  return lane.first + BigInt(lane.explored) * lane.step;
}
