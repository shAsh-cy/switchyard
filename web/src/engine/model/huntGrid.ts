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

/** The lanes drawn before a hunt reports: one empty row per worker, worker i starting at seed i + 1. */
export function idleLanes(workers: number): HuntLane[] {
  return Array.from({ length: workers }, (_, i) => ({
    first: BigInt(1 + i),
    step: BigInt(workers),
    explored: 0,
    found: null,
    foundIndex: null,
    done: false,
  }));
}

/** Who found a hunt's reported seed: the worker (from 1), and the other workers' higher violating seeds. */
export interface Finders {
  /** The worker that found the reported seed, from 1, or null when no lane holds it. */
  readonly worker: number | null;
  /** Workers that hit another violating seed before the search stopped; the lowest is the one reported. */
  readonly others: readonly { readonly worker: number; readonly seed: bigint }[];
}

export function finders(lanes: readonly HuntLane[] | undefined, seed: bigint): Finders {
  const all = lanes ?? [];
  const i = all.findIndex((l) => l.found === seed);
  return {
    worker: i < 0 ? null : i + 1,
    others: all.flatMap((l, w) => (l.found === null || l.found === seed ? [] : [{ worker: w + 1, seed: l.found }])),
  };
}

export interface GridRow {
  /** One value per cell, length `columns * lines`, line by line. */
  readonly cells: Uint8Array;
  readonly lane: HuntLane;
}

export interface Grid {
  readonly rows: readonly GridRow[];
  readonly columns: number;
  /** Lines of cells per worker: the row wraps, up to the limit given, before cells hold more than one seed. */
  readonly lines: number;
  /** Seeds per cell: 1, or a power of two once a worker has explored more seeds than there are cells. */
  readonly seedsPerCell: number;
}

/**
 * The smallest power of two of seeds per cell such that every worker's
 * explored seeds fit in `columns` cells. Doubling keeps earlier cells aligned
 * (a cell of 2s seeds is two cells of s), so the picture rescales without
 * reordering.
 */
export function seedsPerCell(lanes: readonly HuntLane[], columns: number, maxLines = 1): number {
  const most = lanes.reduce((m, l) => Math.max(m, l.explored), 0);
  const cells = columns * Math.max(1, Math.floor(maxLines));
  let per = 1;
  while (most > per * cells) per *= 2;
  return per;
}

/**
 * Lays out a hunt's per-worker progress as at most `columns * maxLines`
 * cells per worker, so the drawing costs the same however many seeds have
 * run. A worker's row wraps onto more lines, one seed per cell, before cells
 * hold more than one seed, so a short hunt shows its violating seed as a
 * cell of its own. `previous` is the lanes of the report before, which marks
 * fresh cells.
 */
export function huntGrid(lanes: readonly HuntLane[], previous: readonly HuntLane[] | undefined, columns: number, maxLines = 1): Grid {
  const cols = Math.max(1, Math.floor(columns));
  const limit = Math.max(1, Math.floor(maxLines));
  const per = seedsPerCell(lanes, cols, limit);
  const most = lanes.reduce((m, l) => Math.max(m, l.explored), 0);
  const lines = Math.min(limit, Math.max(1, Math.ceil(most / per / cols)));
  const total = cols * lines;
  const rows = lanes.map((lane, i) => {
    const cells = new Uint8Array(total);
    const before = previous?.[i]?.explored ?? 0;
    const full = Math.min(total, Math.ceil(lane.explored / per));
    const freshFrom = Math.floor(Math.min(before, lane.explored) / per);
    for (let c = 0; c < full; c++) cells[c] = c >= freshFrom ? Cell.Fresh : Cell.Explored;
    if (lane.foundIndex !== null) {
      const c = Math.floor(lane.foundIndex / per);
      if (c < total) cells[c] = Cell.Found;
    }
    return { cells, lane };
  });
  return { rows, columns: cols, lines, seedsPerCell: per };
}

/**
 * The seeds the cell holding a worker's violating seed covers, when a cell
 * holds more than one seed, so the grid can say which seeds its red cell
 * stands for. Null when there is no violation, a cell is one seed, or the
 * worker's seeds are not a stride.
 */
export function foundCellSeeds(lane: HuntLane, perCell: number): { readonly first: bigint; readonly last: bigint } | null {
  if (lane.foundIndex === null || lane.first === null || perCell <= 1) return null;
  const start = Math.floor(lane.foundIndex / perCell) * perCell;
  return { first: lane.first + BigInt(start) * lane.step, last: lane.first + BigInt(start + perCell - 1) * lane.step };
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
