import { SPEEDS } from "../../engine/playback/controller.ts";
import type { Cursor, LoadedRun } from "../../engine/session/recorderSession.ts";
import { MAX_PX_PER_EVENT, MIN_PX_PER_EVENT } from "../../engine/timeline/renderer.ts";
import type { Store } from "../../engine/session/store.ts";
import { formatTimeNs } from "../../engine/model/units.ts";
import { Button, IconButton, Select } from "../components/index.ts";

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
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Playback">
        <IconButton variant="secondary" icon="jump-start" label="Go to start" onClick={() => { c.seek(0); }} />
        <IconButton variant="secondary" icon="prev-payment" label="Previous event of this payment" shortcut={{ keys: "Shift+Left", aria: "Shift+ArrowLeft" }} onClick={() => { c.stepPayment(-1); }} />
        <IconButton variant="secondary" icon="step-back" label="Previous event" shortcut={{ keys: "Left", aria: "ArrowLeft" }} onClick={() => { c.step(-1); }} />
        <Button
          variant="primary"
          icon={cursor.playing ? "pause" : "play"}
          className="w-20"
          aria-keyshortcuts="Space"
          onClick={() => { c.toggle(); }}
          data-testid="play"
        >
          {cursor.playing ? "Pause" : "Play"}
        </Button>
        <IconButton variant="secondary" icon="step-forward" label="Next event" shortcut={{ keys: "Right", aria: "ArrowRight" }} onClick={() => { c.step(1); }} />
        <IconButton variant="secondary" icon="next-payment" label="Next event of this payment" shortcut={{ keys: "Shift+Right", aria: "Shift+ArrowRight" }} onClick={() => { c.stepPayment(1); }} />
        <IconButton variant="secondary" icon="jump-end" label="Go to end" onClick={() => { c.seek(length); }} />
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Select label="Speed" layout="inline" value={cursor.speed} onChange={(e) => { c.setSpeed(Number(e.target.value)); }}>
          {SPEEDS.map((s) => (
            <option key={s} value={s}>{s}x</option>
          ))}
        </Select>
        <Select
          label="Payment"
          layout="inline"
          className="max-w-[14rem]"
          value={cursor.selectedTxn?.toString() ?? ""}
          onChange={(e) => { c.selectTxn(e.target.value === "" ? null : BigInt(e.target.value)); }}
        >
          <option value="">all</option>
          {run.payments.map((p) => (
            <option key={p.txn.toString()} value={p.txn.toString()}>
              txn {p.txn.toString()}{p.violated ? " (violation)" : ""}
            </option>
          ))}
        </Select>
        <div className="flex items-center gap-1" role="group" aria-label="Zoom">
          <IconButton variant="secondary" icon="zoom-out" label="Zoom out" shortcut={{ keys: "-", aria: "-" }} disabled={zoomValue <= MIN_PX_PER_EVENT} onClick={() => { zoom.set(Math.max(MIN_PX_PER_EVENT, Math.round(zoomValue / 1.5))); }} />
          <IconButton variant="secondary" icon="zoom-in" label="Zoom in" shortcut={{ keys: "+", aria: "+" }} disabled={zoomValue >= MAX_PX_PER_EVENT} onClick={() => { zoom.set(Math.min(MAX_PX_PER_EVENT, Math.round(zoomValue * 1.5))); }} />
        </div>
      </div>
      <p className="num ml-auto text-sm text-muted" aria-live="off" data-testid="position">
        event <span className="text-text">{cursor.seq}</span> / {length} at <span className="text-text">{time}</span>
      </p>
    </div>
  );
}
