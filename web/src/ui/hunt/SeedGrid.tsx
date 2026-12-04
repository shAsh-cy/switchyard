import { useEffect, useRef, useState } from "react";
import { Cell, huntGrid, laneNext, laneSeeds, type Grid } from "../../engine/model/huntGrid.ts";
import type { HuntLane } from "../../engine/sim/engine.ts";
import type { Theme } from "../theme.ts";
import { Chip } from "../components/index.ts";

/** Cell geometry in CSS pixels. */
const CELL_W = 8;
const GAP = 2;
const ROW_H = 28;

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
  const y = 0;
  for (let c = 0; c < grid.columns; c++) {
    const x = c * (CELL_W + GAP);
    const cell = r.cells[c] ?? Cell.Pending;
    ctx.fillStyle = p.pending;
    ctx.fillRect(x, y, CELL_W, ROW_H);
    if (cell === Cell.Pending) continue;
    const last = c === Math.ceil(r.lane.explored / grid.seedsPerCell) - 1;
    const h = cell === Cell.Found || !last ? ROW_H : Math.max(2, Math.round(ROW_H * r.lastFill));
    ctx.fillStyle = cell === Cell.Found ? p.found : cell === Cell.Fresh ? p.fresh : explored;
    ctx.fillRect(x, y + ROW_H - h, CELL_W, h);
  }
}

/**
 * One canvas row per worker. A cell is one seed (or a power-of-two block of
 * seeds once a worker has run more seeds than the row has cells); it fills
 * when its seeds have run, bright when they ran since the last report, and
 * red for the violating seed. Labels and counts are text next to it.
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
  const grid = huntGrid(lanes, previous, columns);

  return (
    <div className="space-y-3" data-testid="seed-grid" data-seeds-per-cell={grid.seedsPerCell}>
      <ol className="space-y-3">
        {grid.rows.map((r, i) => {
          const next = laneNext(r.lane);
          return (
            <li key={i} data-testid={`worker-${String(i + 1)}`} data-explored={r.lane.explored}>
              <div className="mb-1 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs">
                <span className="font-semibold">Worker {i + 1}</span>
                <span className="num text-muted">seeds {laneSeeds(r.lane)}</span>
                <span className="num ml-auto">
                  <span className="text-muted">ran </span>
                  {r.lane.explored.toLocaleString("en-US")}
                  {next !== null && r.lane.explored > 0 && !r.lane.done && (
                    <span className="text-muted"> next {next.toString()}</span>
                  )}
                </span>
                {r.lane.found !== null && <Chip tone="violation" shape>seed <span className="num">{r.lane.found.toString()}</span></Chip>}
              </div>
              <div ref={i === 0 ? wrap : undefined}>
                <RowCanvas grid={grid} row={i} theme={theme} width={width} />
              </div>
            </li>
          );
        })}
      </ol>
      <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted" data-testid="grid-legend">
        <Swatch color="var(--border)" /> not run
        <Swatch color={RAN} /> ran
        <Swatch color="var(--accent)" /> ran in the last update
        <Swatch color="var(--violation)" /> violating seed
        <span className="num">1 cell = {grid.seedsPerCell === 1 ? "1 seed" : `${grid.seedsPerCell.toLocaleString("en-US")} seeds`}</span>
      </p>
    </div>
  );
}

const RAN = "color-mix(in srgb, var(--accent) 45%, transparent)";

function Swatch({ color }: { readonly color: string }) {
  return <span aria-hidden="true" className="-mr-2 inline-block h-3 w-2" style={{ background: color }} />;
}

function RowCanvas({ grid, row, theme, width }: { readonly grid: Grid; readonly row: number; readonly theme: Theme; readonly width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (canvas === null || width === 0) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(ROW_H * dpr);
    const ctx = canvas.getContext("2d");
    if (ctx === null) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, ROW_H);
    const p = readPalette();
    // "Ran" cells are the accent at reduced strength, so fresh cells stand out from them in both themes.
    drawRow(ctx, grid, row, p, mix(p.fresh));
  }, [grid, row, theme, width]);
  return <canvas ref={ref} aria-hidden="true" className="block w-full" style={{ height: ROW_H }} />;
}

/** The accent at 45% opacity, as an rgba string, for "ran" cells. */
function mix(hex: string): string {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (m === null) return hex;
  const [r, g, b] = [m[1], m[2], m[3]].map((x) => parseInt(x ?? "0", 16));
  return `rgba(${String(r)}, ${String(g)}, ${String(b)}, 0.45)`;
}
