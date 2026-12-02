import { useEffect, useRef } from "react";
import type { LoadedRun } from "../../engine/session/recorderSession.ts";
import type { Store } from "../../engine/session/store.ts";
import { density } from "../../engine/timeline/minimap.ts";
import { formatTimeNs } from "../../engine/model/units.ts";
import type { Theme } from "../theme.ts";
import { readPalette } from "../theme.ts";

export interface ScrubberProps {
  readonly run: LoadedRun;
  readonly seq: number;
  readonly selectedTxn: bigint | null;
  readonly theme: Store<Theme>;
}

const HEIGHT = 44;

/** A range input over the run, drawn over a density minimap with violation markers. */
export function Scrubber({ run, seq, selectedTxn, theme }: ScrubberProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const length = run.decoder.length;

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d") ?? null;
    if (canvas === null || ctx === null) return;
    const draw = () => {
      const w = canvas.clientWidth;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(HEIGHT * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const p = readPalette();
      ctx.fillStyle = p.laneBg;
      ctx.fillRect(0, 0, w, HEIGHT);
      const dens = density(run.decoder, Math.max(1, Math.floor(w / 2)), selectedTxn);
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
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(canvas);
    const off = theme.subscribe(draw);
    return () => {
      ro.disconnect();
      off();
    };
  }, [run, selectedTxn, length, theme]);

  const time = seq >= 1 ? formatTimeNs(run.decoder.timeNs(seq)) : "start";
  return (
    <div className="relative" style={{ height: HEIGHT }}>
      <canvas ref={canvasRef} aria-hidden="true" className="absolute inset-0 h-full w-full rounded" />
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
        <button
          key={v}
          type="button"
          className="absolute -top-1 h-3 w-3 -translate-x-1/2 rotate-45 border border-[var(--bg)] bg-[var(--tl-violation)]"
          style={{ left: `${(v / Math.max(1, length)) * 100}%` }}
          title={`Violation at event ${v}`}
          aria-label={`Jump to the violation at event ${v}`}
          onClick={() => {
            run.controller.seek(v);
          }}
        />
      ))}
    </div>
  );
}
