import { useEffect, useRef, useState } from "react";
import type { PlaybackController } from "../../engine/playback/controller.ts";
import type { Store } from "../../engine/session/store.ts";
import type { TraceIndex } from "../../engine/state/traceIndex.ts";
import type { Lane, TimelineModel } from "../../engine/timeline/model.ts";
import { CanvasTimelineRenderer, type TimelineViewState } from "../../engine/timeline/renderer.ts";
import type { Theme } from "../theme.ts";
import { readPalette } from "../theme.ts";

export interface TimelineProps {
  readonly model: TimelineModel;
  readonly index: TraceIndex;
  readonly controller: PlaybackController;
  readonly focus: Store<number | null>;
  readonly chain: Store<boolean>;
  readonly zoom: Store<number>;
  readonly theme: Store<Theme>;
  readonly lanes: readonly Lane[];
  readonly label: string;
  /** Id of the element that offers the same content as text. */
  readonly describedBy?: string;
  readonly height: number;
  readonly onPick: (seq: number) => void;
}

/**
 * Hosts the canvas and redraws it on playback frames, focus, zoom, theme, and
 * resize. Drawing is coalesced to one frame per animation frame.
 */
export function Timeline(props: TimelineProps) {
  const { model, index, controller, focus, chain, zoom, theme, lanes, height, onPick } = props;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<TimelineViewState | null>(null);
  const rendererRef = useRef<CanvasTimelineRenderer | null>(null);
  const [unsupported, setUnsupported] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (canvas === null || wrap === null) return;
    const ctx = canvas.getContext("2d");
    if (ctx === null) {
      setUnsupported(true);
      return;
    }
    const renderer = new CanvasTimelineRenderer(ctx);
    rendererRef.current = renderer;
    renderer.setModel(model);
    let palette = readPalette();
    let pending = 0;
    const draw = () => {
      pending = 0;
      const f = controller.frame;
      const fseq = focus.get();
      const chainSet = chain.get() && fseq !== null ? new Set(index.causalChain(fseq)) : null;
      const v: TimelineViewState = {
        position: f.position,
        pxPerEvent: zoom.get(),
        lanes,
        selectedTxn: f.selectedTxn,
        focus: fseq,
        chain: chainSet,
        palette,
      };
      viewRef.current = v;
      renderer.render(v);
    };
    const schedule = () => {
      if (pending === 0) pending = requestAnimationFrame(draw);
    };
    const resize = () => {
      renderer.resize(wrap.clientWidth, height, window.devicePixelRatio || 1);
      draw();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(wrap);
    resize();
    // Labels are drawn in the self-hosted mono face; redraw once it has loaded.
    let live = true;
    if ("fonts" in document) {
      void document.fonts.ready.then(() => {
        if (live) schedule();
      });
    }
    const offs = [
      controller.subscribe(schedule),
      focus.subscribe(schedule),
      chain.subscribe(schedule),
      zoom.subscribe(schedule),
      theme.subscribe(() => {
        palette = readPalette();
        schedule();
      }),
    ];
    return () => {
      live = false;
      ro.disconnect();
      if (pending !== 0) cancelAnimationFrame(pending);
      for (const off of offs) off();
      rendererRef.current = null;
    };
  }, [model, index, controller, focus, chain, zoom, theme, lanes, height]);

  const pick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const r = rendererRef.current;
    const v = viewRef.current;
    if (r === null || v === null) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const seq = r.hitTest(e.clientX - rect.left, e.clientY - rect.top, v);
    if (seq !== null) onPick(seq);
  };

  return (
    <div ref={wrapRef} className="relative w-full overflow-hidden rounded-sm border border-border" style={{ height }}>
      {unsupported ? (
        <p className="p-4 text-muted">This browser cannot draw the timeline. Use the event table below.</p>
      ) : (
        // The canvas is a picture of the trace; the event table is its text alternative.
        <canvas
          ref={canvasRef}
          // Assistive technology meets an image. The click is a pointer shortcut for picking an event; the event table
          // (the transitions list in the sandbox) gives keyboard users the same events.
          // eslint-disable-next-line jsx-a11y/no-interactive-element-to-noninteractive-role
          role="img"
          aria-label={props.label}
          aria-describedby={props.describedBy}
          className="block h-full w-full cursor-crosshair"
          onClick={pick}
        />
      )}
    </div>
  );
}
