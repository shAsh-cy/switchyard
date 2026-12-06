import { useEffect, useRef, useState, type ReactNode } from "react";
import { Cell, foundCellSeeds, huntGrid, laneNext, laneSeeds, type Grid } from "../../engine/model/huntGrid.ts";
import type { HuntLane } from "../../engine/sim/engine.ts";
import type { Theme } from "../theme.ts";
import { Chip } from "../components/index.ts";

/** Cell geometry in CSS pixels: one line of tall cells, or up to MAX_LINES lines of short ones. */
const CELL_W = 8;
const GAP = 2;
const ROW_H = 24;
const LINE_H = 10;
const MAX_LINES = 8;

const lineHeight = (g: Grid) => (g.lines === 1 ? ROW_H : LINE_H);
const canvasHeight = (g: Grid) => g.lines * lineHeight(g) + (g.lines - 1) * GAP;

interface Palette {
  readonly pending: string;
  readonly fresh: string;
  readonly found: string;
}

function readPalette(): Palette {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string) => css.getPropertyValue(name).trim();
  return { pending: v("--border"), fresh: v("--accent"), found: v("--violation") };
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

function drawRow(ctx: CanvasRenderingContext2D, grid: Grid, row: number, p: Palette, explored: string): void {
  const r = grid.rows[row];
  if (r === undefined) return;
  const lh = lineHeight(grid);
  for (let c = 0; c < r.cells.length; c++) {
    const x = (c % grid.columns) * (CELL_W + GAP);
    const y = Math.floor(c / grid.columns) * (lh + GAP);
    const cell = r.cells[c] ?? Cell.Pending;
    ctx.fillStyle = p.pending;
    ctx.fillRect(x, y, CELL_W, lh);
    if (cell === Cell.Pending) continue;
    const last = c === Math.ceil(r.lane.explored / grid.seedsPerCell) - 1;
    const h = cell === Cell.Found || !last ? lh : Math.max(2, Math.round(lh * r.lastFill));
    ctx.fillStyle = cell === Cell.Found ? p.found : cell === Cell.Fresh ? p.fresh : explored;
    ctx.fillRect(x, y + lh - h, CELL_W, h);
  }
}

/**
 * One canvas per worker. A cell is one seed: the row wraps onto up to
 * MAX_LINES lines before a cell holds a power-of-two block of seeds, and the
 * legend then names the seeds the red cell stands for. A cell fills when its
 * seeds have run, bright when they ran since the last report, and red for the
 * violating seed. Labels and counts are text next to it.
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

  const columns = Math.max(1, Math.floor((width + GAP) / (CELL_W + GAP)));
  const grid = huntGrid(lanes, previous, columns, MAX_LINES);
  const foundIndex = grid.rows.findIndex((r) => r.lane.found !== null);
  const foundRow = grid.rows[foundIndex];
  const range = foundRow === undefined ? null : foundCellSeeds(foundRow.lane, grid.seedsPerCell);
  const foundSeed = foundRow?.lane.found ?? null;

  return (
    <div className="space-y-3" data-testid="seed-grid" data-seeds-per-cell={grid.seedsPerCell} data-lines={grid.lines}>
      <ol className="space-y-3">
        {grid.rows.map((r, i) => {
          const next = laneNext(r.lane);
          return (
            <li key={i} data-testid={`worker-${String(i + 1)}`} data-explored={r.lane.explored}>
              {/* One line per worker: the seed list gives way first, the counts and the chip never wrap. On a phone the
                  chip of a violating seed stays on its row too, with tighter gaps, so no row is taller than the
                  others (design review 10, finding 26); the seed list keeps its start (design review 7, finding 25). */}
              <div className="mb-1 flex items-center gap-x-2 text-xs sm:gap-x-3">
                <span className="shrink-0 font-semibold whitespace-nowrap">Worker {i + 1}</span>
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
        <Swatch color="var(--border)">not run</Swatch>
        <Swatch color={RAN}>ran</Swatch>
        <Swatch color="var(--accent)">ran in the last update</Swatch>
        <Swatch color="var(--violation)">{grid.seedsPerCell === 1 ? "violating seed" : "cell holding the violating seed"}</Swatch>
        <span className="num whitespace-nowrap">1 cell = {grid.seedsPerCell === 1 ? "1 seed" : `${grid.seedsPerCell.toLocaleString("en-US")} seeds`}</span>
      </p>
      {range !== null && foundSeed !== null && (
        <p className="text-xs text-muted" data-testid="grid-found-range">
          The red cell of worker {foundIndex + 1} stands for seeds <span className="num">{range.first.toString()}</span> to{" "}
          <span className="num">{range.last.toString()}</span>; the violating seed among them is{" "}
          <span className="num">{foundSeed.toString()}</span>.
        </p>
      )}
    </div>
  );
}

// 60%: apart from the grey of a cell not run in the light theme too (design review 7, finding 26).
const RAN = "color-mix(in srgb, var(--accent) 60%, transparent)";

/** A legend entry: the swatch and its words never wrap apart. */
function Swatch({ color, children }: { readonly color: string; readonly children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <span aria-hidden="true" className="inline-block h-3 w-2 shrink-0" style={{ background: color }} />
      {children}
    </span>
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
    const p = readPalette();
    // "Ran" cells are the accent at reduced strength, so fresh cells stand out from them in both themes.
    drawRow(ctx, grid, row, p, mix(p.fresh));
  }, [grid, row, theme, width]);
  return <canvas ref={ref} aria-hidden="true" className="block w-full" style={{ height: canvasHeight(grid) }} />;
}

/** The accent at 60% opacity, as an rgba string, for "ran" cells (as RAN). */
function mix(hex: string): string {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (m === null) return hex;
  const [r, g, b] = [m[1], m[2], m[3]].map((x) => parseInt(x ?? "0", 16));
  return `rgba(${String(r)}, ${String(g)}, ${String(b)}, 0.6)`;
}
