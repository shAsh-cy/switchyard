import { useEffect, useRef } from "react";
import type { LoadedRun } from "../../engine/session/recorderSession.ts";
import type { Store } from "../../engine/session/store.ts";
import { density, type Density } from "../../engine/timeline/minimap.ts";
import type { SeqRange } from "../../engine/timeline/viewport.ts";
import { formatAxisPoint } from "../../engine/timeline/axis.ts";
import type { Theme } from "../theme.ts";
import { readPalette } from "../theme.ts";
import { ViolationMarker } from "../components/index.ts";

export interface ScrubberProps {
  readonly run: LoadedRun;
  readonly seq: number;
  readonly selectedTxn: bigint | null;
  readonly theme: Store<Theme>;
  /** The events in the timeline's window, outlined on the overview. */
  readonly visible?: Store<SeqRange | null>;
}

const HEIGHT = 44;

/** Plot x of the left and right edges of a seq range on an overview `w` pixels wide. */
export function bracketX(r: SeqRange, length: number, w: number): [number, number] {
  const n = Math.max(1, length);
  const a = (Math.max(0, r.from - 1) / n) * w;
  const b = (Math.min(n, r.to) / n) * w;
  return [Math.max(0, a), Math.min(w, Math.max(a + 2, b))];
}

/**
 * A range input over the run, drawn over an overview of the whole run: event
 * density, the selected payment's events in the switch's colour, fault ticks
 * along the top, violations, and a bracket around the timeline's window.
 */
export function Scrubber({ run, seq, selectedTxn, theme, visible }: ScrubberProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const length = run.decoder.length;

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d") ?? null;
    if (canvas === null || ctx === null) return;
    let dens: Density | null = null;
    const draw = () => {
      const w = canvas.clientWidth;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(HEIGHT * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const p = readPalette();
      ctx.fillStyle = p.laneBg;
      ctx.fillRect(0, 0, w, HEIGHT);
      const bins = Math.max(1, Math.floor(w / 2));
      if (dens?.bins !== bins) dens = density(run.decoder, bins, selectedTxn);
      const bw = w / dens.bins;
      for (let i = 0; i < dens.bins; i++) {
        const x = i * bw;
        const h = ((dens.all[i] ?? 0) / dens.max) * (HEIGHT - 8);
        ctx.fillStyle = p.grid;
        ctx.fillRect(x, HEIGHT - h, Math.max(1, bw - 0.5), h);
        const th = ((dens.txn[i] ?? 0) / dens.max) * (HEIGHT - 8);
        ctx.fillStyle = p.lanes[1] ?? p.text;
        ctx.fillRect(x, HEIGHT - th, Math.max(1, bw - 0.5), th);
        if ((dens.faults[i] ?? 0) > 0) {
          ctx.fillStyle = p.dropped;
          ctx.fillRect(x, 0, Math.max(1, bw - 0.5), 3);
        }
      }
      ctx.fillStyle = p.violation;
      for (const v of run.index.violations) {
        const x = (v / Math.max(1, length)) * w;
        ctx.fillRect(x - 1, 0, 2, HEIGHT);
      }
      // The whole run's edge, so the stretch after the window's outline reads as more of the run, not a stray zone
      // (design review 8, finding 20).
      ctx.strokeStyle = p.grid;
      ctx.lineWidth = 1;
      ctx.strokeRect(0.5, 0.5, w - 1, HEIGHT - 1);
      const r = visible?.get() ?? null;
      if (r !== null && r.to >= r.from) {
        const [a, b] = bracketX(r, length, w);
        ctx.strokeStyle = p.text;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(a + 0.75, 5.75, b - a - 1.5, HEIGHT - 6.5);
      }
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(canvas);
    const offs = [theme.subscribe(draw), visible?.subscribe(draw) ?? (() => undefined)];
    return () => {
      ro.disconnect();
      for (const off of offs) off();
    };
  }, [run, selectedTxn, length, theme, visible]);

  const time = seq >= 1 ? formatAxisPoint(run.decoder.timeNs(seq), run.model.endNs) : "start";
  return (
    <div className="space-y-1">
      <p className="flex flex-wrap justify-between gap-x-4 text-xs text-muted" data-testid="overview-caption">
        <span>
          Whole run, <span className="num">{length}</span> events
          {selectedTxn !== null && <span className="hidden sm:inline">. Coloured bars: txn {selectedTxn.toString()}</span>}
        </span>
        <span className="hidden sm:inline">Grey ticks: faults. Outline: the window above.</span>
      </p>
      <div className="relative" style={{ height: HEIGHT }}>
        <canvas ref={canvasRef} aria-hidden="true" className="absolute inset-0 h-full w-full rounded-sm" />
        <input
          type="range"
          className="scrub absolute inset-0"
          min={0}
          max={length}
          step={1}
          value={seq}
          aria-label="Playhead"
          aria-valuetext={`event ${seq} of ${length}, ${time}`}
          onChange={(e) => {
            run.controller.seek(Number(e.target.value));
          }}
        />
        {run.index.violations.slice(0, 20).map((v) => (
          <ViolationMarker
            key={v}
            left={`${(v / Math.max(1, length)) * 100}%`}
            label={`Jump to the violation at event ${v}`}
            onClick={() => {
              run.controller.seek(v);
            }}
          />
        ))}
      </div>
    </div>
  );
}
