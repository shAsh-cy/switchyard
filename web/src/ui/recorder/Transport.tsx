import { SPEEDS } from "../../engine/playback/controller.ts";
import type { Cursor, LoadedRun } from "../../engine/session/recorderSession.ts";
import type { Store } from "../../engine/session/store.ts";
import { MAX_ZOOM, MIN_ZOOM, zoomStep } from "../../engine/timeline/viewport.ts";
import { formatAxisPoint } from "../../engine/timeline/axis.ts";
import { eventText, positionText, type StoryStep } from "../../engine/narration/position.ts";
import { IconButton, Segmented, Select } from "../components/index.ts";

export interface TransportProps {
  readonly run: LoadedRun;
  readonly cursor: Cursor;
  readonly zoom: Store<number>;
  readonly zoomValue: number;
  /** Whether all traffic is drawn behind the selected payment. */
  readonly allTraffic: boolean;
  readonly onAllTraffic: (on: boolean) => void;
  readonly onFit: () => void;
  /** The selected payment's story step at the playhead; null without a payment. */
  readonly step: StoryStep | null;
}

/** Playback, speed, payment, focus, and zoom controls, directly under the timeline. */
export function Transport({ run, cursor, zoom, zoomValue, allTraffic, onAllTraffic, onFit, step }: TransportProps) {
  const c = run.controller;
  const length = run.decoder.length;
  // In the unit of the time axis, like every time in the recorder.
  const time = formatAxisPoint(cursor.seq >= 1 ? run.decoder.timeNs(cursor.seq) : 0, run.model.endNs);
  const payment = cursor.selectedTxn !== null;
  const selected = cursor.selectedTxn?.toString() ?? "";
  const violated = run.payments.find((p) => p.txn === cursor.selectedTxn)?.violated === true;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <div className="flex items-center gap-1" role="group" aria-label="Playback">
        <IconButton variant="secondary" icon="jump-start" label="Go to start" onClick={() => { c.seek(0); }} />
        <IconButton variant="secondary" icon="step-back" label="Previous event" shortcut={{ keys: "Left", aria: "ArrowLeft" }} onClick={() => { c.step(-1); }} />
        {/* Secondary, like the buttons beside it, with an active state while playing: the page keeps one primary
            action, "Watch a bug get caught" (design review 8, G6). Not aria-pressed: the name says Play or Pause. */}
        <IconButton
          variant="secondary"
          data-active={cursor.playing ? "true" : undefined}
          icon={cursor.playing ? "pause" : "play"}
          label={cursor.playing ? "Pause" : "Play"}
          shortcut={{ keys: "Space", aria: "Space" }}
          onClick={() => { c.toggle(); }}
          data-testid="play"
        />
        <IconButton variant="secondary" icon="step-forward" label="Next event" shortcut={{ keys: "Right", aria: "ArrowRight" }} onClick={() => { c.step(1); }} />
        <IconButton variant="secondary" icon="jump-end" label="Go to end" onClick={() => { c.seek(length); }} />
      </div>
      <Select label="Speed" layout="inline" value={cursor.speed} onChange={(e) => { c.setSpeed(Number(e.target.value)); }}>
        {SPEEDS.map((s) => (
          <option key={s} value={s}>{s}×</option>
        ))}
      </Select>
      <Select
        label="Payment"
        layout="inline"
        className="max-w-[13rem]"
        title={payment ? `txn ${selected}${violated ? " (violation)" : ""}` : "all payments"}
        value={selected}
        onChange={(e) => { c.selectTxn(e.target.value === "" ? null : BigInt(e.target.value)); }}
      >
        <option value="">all payments</option>
        {run.payments.map((p) => (
          <option key={p.txn.toString()} value={p.txn.toString()}>
            txn {p.txn.toString()}{p.violated ? " (violation)" : ""}
          </option>
        ))}
      </Select>
      {payment && (
        <Segmented
          label="Messages drawn"
          options={[
            { id: "only", label: `Only txn ${selected}`, icon: "filter" },
            // One name in every run (design review 7, finding 18), as the note of the others' messages counts them.
            { id: "all", label: "All traffic" },
          ]}
          value={allTraffic ? "all" : "only"}
          onChange={(id) => { onAllTraffic(id === "all"); }}
          data-testid="traffic"
        />
      )}
      <div className="flex items-center gap-1" role="group" aria-label="Zoom">
        <IconButton variant="secondary" icon="zoom-out" label="Zoom out" shortcut={{ keys: "-", aria: "-" }} disabled={zoomValue <= MIN_ZOOM} onClick={() => { zoom.set(zoomStep(zoomValue, -1)); }} />
        <IconButton variant="secondary" icon="zoom-in" label="Zoom in" shortcut={{ keys: "+", aria: "+" }} disabled={zoomValue >= MAX_ZOOM} onClick={() => { zoom.set(zoomStep(zoomValue, 1)); }} />
        <IconButton variant="secondary" icon="zoom-fit" label={payment ? "Fit the payment" : "Fit the view"} onClick={onFit} data-testid="zoom-fit" />
      </div>
      <p className="num ml-auto text-xs text-muted" aria-live="off" title={eventText(cursor.seq, length)} data-testid="position" data-seq={cursor.seq} data-events={length}>
        <span className="text-text">{positionText(cursor.seq, length, step)}</span>, recorded at <span className="text-text">{time}</span>
      </p>
    </div>
  );
}
