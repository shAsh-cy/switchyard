import { useEffect, useRef, useState } from "react";
import { Cell, foundCellSeeds, huntGrid, laneNext, laneSeeds, type Grid } from "../../engine/model/huntGrid.ts";
import type { HuntLane } from "../../engine/sim/engine.ts";
import type { Theme } from "../theme.ts";
import { Board, Chip, Lamp, Nameplate } from "../components/index.ts";

/** Lamp geometry in CSS pixels: a square place per lamp, up to MAX_LINES lines of them per worker. */
const CELL = 8;
const GAP = 2;
const LAMP_R = 3.5;
const MAX_LINES = 8;

const canvasHeight = (g: Grid) => g.lines * CELL + (g.lines - 1) * GAP;

/** The lamps' colours: the yard's aspects (src/ui/tokens.css), so a seed's run reads as a run through the yard. */
interface Palette {
  readonly off: string;
  readonly clear: string;
  readonly lit: string;
  readonly danger: string;
}

function readPalette(): Palette {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string) => css.getPropertyValue(name).trim();
  return { off: v("--yard-lamp-off"), clear: v("--yard-clear"), lit: v("--yard-track-on"), danger: v("--yard-danger") };
}

/** The idle lanes drawn before a hunt starts: one empty row per worker. */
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

/** Lamp colour by cell: not run, ran clear, ran since the last report, the violating seed. */
const ASPECT_OF: Readonly<Record<Cell, keyof Palette>> = {
  [Cell.Pending]: "off",
  [Cell.Explored]: "clear",
  [Cell.Fresh]: "lit",
  [Cell.Found]: "danger",
};
const CELLS: readonly Cell[] = [Cell.Pending, Cell.Explored, Cell.Fresh, Cell.Found];

function drawRow(ctx: CanvasRenderingContext2D, grid: Grid, row: number, p: Palette): void {
  const r = grid.rows[row];
  if (r === undefined) return;
  // One path per aspect, so a report costs four fills however many lamps there are.
  for (const cell of CELLS) {
    ctx.fillStyle = p[ASPECT_OF[cell]];
    ctx.beginPath();
    for (let c = 0; c < r.cells.length; c++) {
      if (r.cells[c] !== cell) continue;
      const x = (c % grid.columns) * (CELL + GAP) + CELL / 2;
      const y = Math.floor(c / grid.columns) * (CELL + GAP) + CELL / 2;
      ctx.moveTo(x + LAMP_R, y);
      ctx.arc(x, y, LAMP_R, 0, 2 * Math.PI);
    }
    ctx.fill();
  }
}

/**
 * The dispatcher's board: one row of lamps per worker, a lamp per seed. A
 * row wraps onto up to MAX_LINES lines before a lamp stands for a
 * power-of-two block of seeds, and the legend then names the seeds the red
 * lamp stands for. A lamp lights clear when its seeds ran through the yard
 * without a violation, white while they ran since the last report, and red
 * for the violating seed. Names and counts are text beside it.
 */
export function SeedGrid({ lanes, previous, theme }: { readonly lanes: readonly HuntLane[]; readonly previous: readonly HuntLane[] | undefined; readonly theme: Theme }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const el = wrap.current;
    if (el === null) return;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      setWidth(el.clientWidth);
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
    };
  }, []);

  const columns = Math.max(1, Math.floor((width + GAP) / (CELL + GAP)));
  const grid = huntGrid(lanes, previous, columns, MAX_LINES);
  const foundIndex = grid.rows.findIndex((r) => r.lane.found !== null);
  const foundRow = grid.rows[foundIndex];
  const range = foundRow === undefined ? null : foundCellSeeds(foundRow.lane, grid.seedsPerCell);
  const foundSeed = foundRow?.lane.found ?? null;

  return (
    <Board as="div" className="space-y-3 p-3" data-testid="seed-grid" data-seeds-per-cell={grid.seedsPerCell} data-lines={grid.lines}>
      <ol className="space-y-3">
        {grid.rows.map((r, i) => {
          const next = laneNext(r.lane);
          return (
            <li key={i} data-testid={`worker-${String(i + 1)}`} data-explored={r.lane.explored}>
              {/* One line per worker: the seed list gives way first, the counts and the chip never wrap. On a phone the
                  chip of a violating seed stays on its row too, with tighter gaps, so no row is taller than the
                  others; the seed list keeps its start. */}
              <div className="mb-1.5 flex items-center gap-x-2 text-xs sm:gap-x-3">
                <span className="shrink-0 whitespace-nowrap"><Nameplate size="sm">Worker {i + 1}</Nameplate></span>
                <span className="num min-w-0 truncate text-muted">seeds {laneSeeds(r.lane)}</span>
                <span className="num ml-auto shrink-0 whitespace-nowrap">
                  <span className="text-muted">ran </span>
                  {r.lane.explored.toLocaleString("en-US")}
                  {next !== null && r.lane.explored > 0 && !r.lane.done && (
                    <span className="text-muted"> next {next.toString()}</span>
                  )}
                </span>
                {r.lane.found !== null && (
                  <span className="shrink-0 whitespace-nowrap">
                    <Chip tone="violation" shape>seed <span className="num">{r.lane.found.toString()}</span></Chip>
                  </span>
                )}
              </div>
              <div ref={i === 0 ? wrap : undefined}>
                <RowCanvas grid={grid} row={i} theme={theme} width={width} />
              </div>
            </li>
          );
        })}
      </ol>
      <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted" data-testid="grid-legend">
        <Lamp aspect="dark">not run</Lamp>
        <Lamp aspect="clear">ran, no violation</Lamp>
        <Lamp aspect="lit">ran in the last update</Lamp>
        <Lamp aspect="danger">{grid.seedsPerCell === 1 ? "violating seed" : "lamp holding the violating seed"}</Lamp>
        <span className="num whitespace-nowrap">1 lamp = {grid.seedsPerCell === 1 ? "1 seed" : `${grid.seedsPerCell.toLocaleString("en-US")} seeds`}</span>
      </p>
      {range !== null && foundSeed !== null && (
        <p className="text-xs text-muted" data-testid="grid-found-range">
          The red lamp of worker {foundIndex + 1} stands for seeds <span className="num">{range.first.toString()}</span> to{" "}
          <span className="num">{range.last.toString()}</span>; the violating seed among them is{" "}
          <span className="num">{foundSeed.toString()}</span>.
        </p>
      )}
    </Board>
  );
}

function RowCanvas({ grid, row, theme, width }: { readonly grid: Grid; readonly row: number; readonly theme: Theme; readonly width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (canvas === null || width === 0) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    const height = canvasHeight(grid);
    canvas.height = Math.round(height * dpr);
    const ctx = canvas.getContext("2d");
    if (ctx === null) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    drawRow(ctx, grid, row, readPalette());
  }, [grid, row, theme, width]);
  return <canvas ref={ref} aria-hidden="true" className="block w-full" style={{ height: canvasHeight(grid) }} />;
}
