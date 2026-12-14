import { benchmarkTrace } from "../engine/fixtures/stories.ts";
import { TimelineModel } from "../engine/timeline/model.ts";
import { CanvasTimelineRenderer, plotWidthFor } from "../engine/timeline/renderer.ts";
import { CheckpointIndex } from "../engine/state/checkpoints.ts";
import { PaymentModels } from "../engine/payment/models.ts";
import { RunTraffic } from "../engine/payment/traffic.ts";
import { TraceIndex } from "../engine/state/traceIndex.ts";
import { BinaryTraceDecoder } from "../engine/trace/decoder.ts";
import { readPalette } from "../ui/theme.ts";

export interface BenchResult {
  readonly events: number;
  readonly frames: number;
  /** Mean and 95th percentile time of one render call, including rasterisation. */
  readonly meanMs: number;
  readonly p95Ms: number;
  /** Frames delivered per second while scrubbing with requestAnimationFrame. */
  readonly scrubFps: number;
}

/**
 * Renders a synthetic 100,000-event trace while moving the playhead across
 * it, and reports per-frame cost. Opened with ?bench=timeline.
 */
export async function runTimelineBench(canvas: HTMLCanvasElement, payments = 2800): Promise<BenchResult> {
  const ctx = canvas.getContext("2d");
  if (ctx === null) throw new Error("no 2d context");
  const model = new TimelineModel(new BinaryTraceDecoder(benchmarkTrace(payments)));
  const r = new CanvasTimelineRenderer(ctx);
  r.setModel(model);
  r.resize(1440, 420, window.devicePixelRatio || 1);
  const palette = readPalette();
  const lanes = model.lanesFor(5n);
  const index = new TraceIndex(model.decoder);
  const paymentEvents = index.eventsOf(5n);
  // The selected payment's names come from its shared model, as in the recorder.
  const traffic = new RunTraffic(model, new PaymentModels({ decoder: model.decoder, index, model, checkpoints: new CheckpointIndex(model.decoder) }).of(5n));
  // Alternate between about 80 and about 360 events in view, with all
  // traffic drawn behind the selected payment: the heaviest recorder frame.
  const meanGap = (model.endNs - model.startNs) / model.length;
  const scales = [meanGap / 18, meanGap / 4];
  const plot = plotWidthFor(1440);
  const times: number[] = [];
  const frames = 300;
  let rafFrames = 0;
  const start = performance.now();
  await new Promise<void>((resolve) => {
    const tick = () => {
      const i = rafFrames++;
      const t0 = performance.now();
      const position = (i * 337) % model.length;
      const playheadNs = model.timeOf(position);
      const nsPerPx = scales[i % 2] ?? meanGap;
      r.render({
        position,
        playheadNs,
        t0: playheadNs - nsPerPx * plot * 0.62,
        nsPerPx,
        lanes,
        selectedTxn: 5n,
        paymentEvents,
        allTraffic: true,
        focus: null,
        chain: null,
        steps: null,
        inFlight: true,
        traffic,
        palette,
      });
      // Reading a pixel forces the canvas to finish drawing this frame.
      ctx.getImageData(0, 0, 1, 1);
      times.push(performance.now() - t0);
      if (rafFrames < frames) requestAnimationFrame(tick);
      else resolve();
    };
    requestAnimationFrame(tick);
  });
  const elapsed = performance.now() - start;
  const sorted = [...times].sort((a, b) => a - b);
  return {
    events: model.length,
    frames,
    meanMs: times.reduce((a, b) => a + b, 0) / times.length,
    p95Ms: sorted[Math.floor(sorted.length * 0.95)] ?? 0,
    scrubFps: (frames * 1000) / elapsed,
  };
}

export function mount(root: HTMLElement): void {
  root.innerHTML = "";
  const canvas = document.createElement("canvas");
  canvas.style.width = "1440px";
  canvas.style.height = "420px";
  const out = document.createElement("pre");
  out.id = "bench-result";
  out.textContent = "running";
  root.append(canvas, out);
  runTimelineBench(canvas).then(
    (r) => {
      out.textContent = JSON.stringify(r);
    },
    (e: unknown) => {
      out.textContent = JSON.stringify({ error: String(e) });
    },
  );
}
