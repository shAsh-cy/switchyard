import { useEffect, useRef, useState } from "react";
import type { Lane } from "../../engine/timeline/model.ts";
import type { CanvasTimelineRenderer, LayoutProbe } from "../../engine/timeline/renderer.ts";
import type { TimelineView } from "../../engine/timeline/view.ts";
import type { SeqRange } from "../../engine/timeline/viewport.ts";
import { readPalette } from "../theme.ts";

export interface TimelineProps {
  /** The train graph's engine: its window, its fits, and its drawing from the playback loop. */
  readonly view: TimelineView;
  readonly lanes: readonly Lane[];
  readonly label: string;
  /** Id of the element that offers the same content as text. */
  readonly describedBy?: string;
  /** Height in CSS pixels, or a CSS length the host element takes. */
  readonly height: number | string;
  /** Numbered freeze-frame steps by seq. */
  readonly steps?: ReadonlyMap<number, number> | null;
  /** Events to fit into view whenever this changes, for example a freeze-frame's first and last step. */
  readonly fitTo?: SeqRange | null;
  /** Draws messages in flight at the playhead; off under reduced motion. */
  readonly animate?: boolean;
  /**
   * The events of the selected payment's story steps, in order: the step at the playhead is kept in view as the
   * playhead follows, and its arrow is labelled first.
   */
  readonly storySteps?: readonly number[];
}

const NO_STEPS: readonly number[] = [];

/** The window of the end-to-end tests' build, where the timeline exposes what it drew (VITE_LAYOUT_PROBE). */
type ProbeWindow = Window & { __switchyardLayoutProbe?: () => LayoutProbe };

/**
 * The canvas of the train graph. Its engine (TimelineView) holds the window
 * and draws from the playback controller's frame loop; this component
 * attaches a renderer on the canvas to it and passes it the canvas's size,
 * pointer input, and what the recorder shows.
 */
export function Timeline(props: TimelineProps) {
  const { view, lanes, height, steps = null, fitTo = null, animate = true, storySteps = NO_STEPS } = props;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [unsupported, setUnsupported] = useState(false);

  // Before the engine is attached, so its first fit has the lanes.
  useEffect(() => {
    view.show({ lanes, steps, storySteps, fitTo, motion: animate });
  }, [view, lanes, steps, storySteps, fitTo, animate]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (canvas === null || wrap === null) return;
    const ctx = canvas.getContext("2d");
    if (ctx === null) {
      setUnsupported(true);
      return;
    }
    // The graph draws only while its canvas is on screen (or about to be), and not before the page's first idle moment
    // unless the reader reaches for it first: its first draw is a long task that would otherwise follow the first paint,
    // and on a phone the graph is below the fold (ADR 0028).
    let onScreen = typeof IntersectionObserver === "undefined";
    let idle = false;
    const update = () => {
      view.setShown(onScreen && idle);
    };
    update();
    const seen = onScreen ? null : new IntersectionObserver((entries) => {
      onScreen = entries.some((e) => e.isIntersecting);
      update();
    }, { rootMargin: NEAR_SCREEN });
    seen?.observe(wrap);
    const ready = () => {
      idle = true;
      update();
    };
    const cancelIdle = whenIdle(ready);
    wrap.addEventListener("pointerdown", ready);
    wrap.addEventListener("wheel", ready, { passive: true });
    // The renderer is most of the graph's code: it loads beside the first paint, not in it.
    let detach: (() => void) | null = null;
    let live = true;
    void import("../../engine/timeline/renderer.ts").then((m) => {
      if (live) detach = attach(view, canvas, wrap, new m.CanvasTimelineRenderer(ctx, m.offscreenLayer()));
    });
    return () => {
      live = false;
      cancelIdle();
      seen?.disconnect();
      wrap.removeEventListener("pointerdown", ready);
      wrap.removeEventListener("wheel", ready);
      detach?.();
      view.setShown(true);
    };
  }, [view]);

  return (
    <div ref={wrapRef} className="relative w-full overflow-hidden rounded-sm border border-border" style={{ height }}>
      {unsupported ? (
        <p className="p-4 text-muted">This browser cannot draw the train graph. Use the departure board below.</p>
      ) : (
        // The canvas is a picture of the trace; the departure board and the step list are its text alternative.
        <canvas
          ref={canvasRef}
          // Assistive technology meets an image. Clicks, drags, and the wheel are pointer shortcuts for picking an
          // event and moving the window; the departure board, the narration, and the zoom buttons give keyboard users
          // the same.
          // eslint-disable-next-line jsx-a11y/no-interactive-element-to-noninteractive-role
          role="img"
          aria-label={props.label}
          aria-describedby={props.describedBy}
          className="block h-full w-full cursor-grab touch-pan-y active:cursor-grabbing"
        />
      )}
    </div>
  );
}

/** How far beyond the screen the graph counts as on it, so it has drawn by the time it scrolls in. */
const NEAR_SCREEN = "50% 0px";
/** The longest the first draw waits for the page to be idle. */
const IDLE_TIMEOUT_MS = 1000;

/** Calls `fn` once the page is idle, or after IDLE_TIMEOUT_MS; returns a cancel. */
function whenIdle(fn: () => void): () => void {
  if (typeof window.requestIdleCallback === "function") {
    const id = window.requestIdleCallback(fn, { timeout: IDLE_TIMEOUT_MS });
    return () => { window.cancelIdleCallback(id); };
  }
  const id = window.setTimeout(fn, IDLE_TIMEOUT_MS);
  return () => { window.clearTimeout(id); };
}

/** Attaches `renderer` on the canvas to the view, with the canvas's size, fonts and pointer input; returns a detach. */
function attach(view: TimelineView, canvas: HTMLCanvasElement, wrap: HTMLElement, renderer: CanvasTimelineRenderer): () => void {
  // The end-to-end tests read what the timeline drew. The flag is a build-time constant that
  // only their build sets, so a production bundle has neither this hook nor the global.
  if (import.meta.env.VITE_LAYOUT_PROBE === "1") (window as ProbeWindow).__switchyardLayoutProbe = () => renderer.layoutProbe();
  // Labels are drawn in the self-hosted mono face. A canvas does not ask for a web font by itself, so ask for it
  // on the first draw, which reads the palette (and the face's name), and once any face has loaded measure the
  // labels again: boxes sized for the fallback face would cut or overlap the real glyphs.
  let live = true;
  const remeasure = () => {
    if (live) view.fontsLoaded();
  };
  const fonts = "fonts" in document ? document.fonts : null;
  view.attach(renderer, {
    // Read on the first draw, not here: reading the theme's tokens forces a style pass, which on mount would add
    // to the task that commits the page.
    palette: readPalette,
    usesFont: (font) => {
      void fonts?.load(`600 11px ${font}`).then(remeasure, remeasure);
    },
  });
  fonts?.addEventListener("loadingdone", remeasure);
  const resize = () => {
    view.resize(wrap.clientWidth, wrap.clientHeight, window.devicePixelRatio || 1);
  };
  const ro = new ResizeObserver(resize);
  ro.observe(wrap);
  resize();
  const stopInput = listen(view, canvas);
  return () => {
    live = false;
    fonts?.removeEventListener("loadingdone", remeasure);
    ro.disconnect();
    stopInput();
    view.detach();
    if (import.meta.env.VITE_LAYOUT_PROBE === "1") delete (window as ProbeWindow).__switchyardLayoutProbe;
  };
}

/** Passes the canvas's wheel and pointer input to the view; returns a stop. */
function listen(view: TimelineView, canvas: HTMLCanvasElement): () => void {
  // Wheel: not passive, so the page does not scroll while the pointer is over the timeline.
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    view.wheel(e.deltaX, e.deltaY, e.offsetX);
  };
  const local = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const onDown = (e: PointerEvent) => {
    canvas.setPointerCapture(e.pointerId);
    const p = local(e);
    view.pointerDown(e.pointerId, p.x, p.y);
  };
  // A note under the pointer says what it stands for, in full, in the canvas's tooltip.
  const onMove = (e: PointerEvent) => {
    const p = local(e);
    const title = view.pointerMove(e.pointerId, p.x, p.y);
    if (title !== null && canvas.title !== title) canvas.title = title;
  };
  const onUp = (e: PointerEvent) => {
    view.pointerUp(e.pointerId);
  };
  const onCancel = (e: PointerEvent) => {
    view.pointerCancel(e.pointerId);
  };
  canvas.addEventListener("wheel", onWheel, { passive: false });
  canvas.addEventListener("pointerdown", onDown);
  canvas.addEventListener("pointermove", onMove);
  canvas.addEventListener("pointerup", onUp);
  canvas.addEventListener("pointercancel", onCancel);
  return () => {
    canvas.removeEventListener("wheel", onWheel);
    canvas.removeEventListener("pointerdown", onDown);
    canvas.removeEventListener("pointermove", onMove);
    canvas.removeEventListener("pointerup", onUp);
    canvas.removeEventListener("pointercancel", onCancel);
  };
}
