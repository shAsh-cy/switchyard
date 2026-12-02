import { SPEEDS } from "../../engine/playback/controller.ts";
import type { Cursor, LoadedRun } from "../../engine/session/recorderSession.ts";
import { MAX_PX_PER_EVENT, MIN_PX_PER_EVENT } from "../../engine/timeline/renderer.ts";
import type { Store } from "../../engine/session/store.ts";
import { formatTimeNs } from "../../engine/model/units.ts";

export interface TransportProps {
  readonly run: LoadedRun;
  readonly cursor: Cursor;
  readonly zoom: Store<number>;
  readonly zoomValue: number;
}

export function Transport({ run, cursor, zoom, zoomValue }: TransportProps) {
  const c = run.controller;
  const length = run.decoder.length;
  const time = cursor.seq >= 1 ? formatTimeNs(run.decoder.timeNs(cursor.seq)) : "0 ns";
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex items-center gap-1" role="group" aria-label="Playback">
        <button type="button" className="btn btn-icon" aria-label="Go to start" onClick={() => { c.seek(0); }}>|&lt;</button>
        <button type="button" className="btn btn-icon" aria-label="Previous event of this payment" title="Shift+Left" onClick={() => { c.stepPayment(-1); }}>&lt;&lt;</button>
        <button type="button" className="btn btn-icon" aria-label="Previous event" title="Left" onClick={() => { c.step(-1); }}>&lt;</button>
        <button type="button" className="btn btn-primary w-20" aria-label={cursor.playing ? "Pause" : "Play"} title="Space" onClick={() => { c.toggle(); }} data-testid="play">
          {cursor.playing ? "Pause" : "Play"}
        </button>
        <button type="button" className="btn btn-icon" aria-label="Next event" title="Right" onClick={() => { c.step(1); }}>&gt;</button>
        <button type="button" className="btn btn-icon" aria-label="Next event of this payment" title="Shift+Right" onClick={() => { c.stepPayment(1); }}>&gt;&gt;</button>
        <button type="button" className="btn btn-icon" aria-label="Go to end" onClick={() => { c.seek(length); }}>&gt;|</button>
      </div>
      <label className="flex items-center gap-1 text-dim">
        <span>Speed</span>
        <select className="field" value={cursor.speed} onChange={(e) => { c.setSpeed(Number(e.target.value)); }}>
          {SPEEDS.map((s) => (
            <option key={s} value={s}>{s}x</option>
          ))}
        </select>
      </label>
      <label className="flex items-center gap-1 text-dim">
        <span>Payment</span>
        <select
          className="field"
          value={cursor.selectedTxn?.toString() ?? ""}
          onChange={(e) => { c.selectTxn(e.target.value === "" ? null : BigInt(e.target.value)); }}
        >
          <option value="">all</option>
          {run.payments.map((p) => (
            <option key={p.txn.toString()} value={p.txn.toString()}>
              txn {p.txn.toString()}{p.violated ? " (violation)" : ""}
            </option>
          ))}
        </select>
      </label>
      <div className="flex items-center gap-1" role="group" aria-label="Zoom">
        <button type="button" className="btn btn-icon" aria-label="Zoom out" disabled={zoomValue <= MIN_PX_PER_EVENT} onClick={() => { zoom.set(Math.max(MIN_PX_PER_EVENT, Math.round(zoomValue / 1.5))); }}>-</button>
        <button type="button" className="btn btn-icon" aria-label="Zoom in" disabled={zoomValue >= MAX_PX_PER_EVENT} onClick={() => { zoom.set(Math.min(MAX_PX_PER_EVENT, Math.round(zoomValue * 1.5))); }}>+</button>
      </div>
      <p className="num ml-auto text-dim" aria-live="off" data-testid="position">
        event <span className="text-text">{cursor.seq}</span> / {length} at <span className="text-text">{time}</span>
      </p>
    </div>
  );
}
