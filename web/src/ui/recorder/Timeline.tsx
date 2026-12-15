import { useEffect, useRef, useState } from "react";
import type { PaymentModels } from "../../engine/payment/models.ts";
import { RunTraffic } from "../../engine/payment/traffic.ts";
import type { PlaybackController } from "../../engine/playback/controller.ts";
import type { Store } from "../../engine/session/store.ts";
import type { TraceIndex } from "../../engine/state/traceIndex.ts";
import type { Lane, TimelineModel } from "../../engine/timeline/model.ts";
import { CanvasTimelineRenderer, gutterFor, offscreenLayer, plotWidthFor, type LayoutProbe, type TimelineViewState } from "../../engine/timeline/renderer.ts";
import { chainFit, onLanes, paymentFit, wholeFit, type PaymentWindow, type ViewFit } from "../../engine/timeline/fit.ts";
import { narratedAt } from "../../engine/narration/position.ts";
import { FIT_ZOOM, FOLLOW_MARGIN, TimelineViewport, clampZoom, type SeqRange } from "../../engine/timeline/viewport.ts";
import { TimeWarp } from "../../engine/timeline/warp.ts";
import type { Theme } from "../theme.ts";
import { readPalette } from "../theme.ts";
import type { TimelinePalette } from "../../engine/timeline/renderer.ts";

export interface TimelineProps {
  readonly model: TimelineModel;
  readonly index: TraceIndex;
  readonly controller: PlaybackController;
  readonly focus: Store<number | null>;
  readonly chain: Store<boolean>;
  /** Zoom level; the value when the view was last fitted means "fit". */
  readonly zoom: Store<number>;
  readonly theme: Store<Theme>;
  /** The run's payment models: the selected payment's messages and events are named from its shared model. */
  readonly payments: PaymentModels;
  readonly lanes: readonly Lane[];
  readonly label: string;
  /** Id of the element that offers the same content as text. */
  readonly describedBy?: string;
  /** Height in CSS pixels, or a CSS length the host element takes. */
  readonly height: number | string;
  readonly onPick: (seq: number) => void;
  /** With a selected payment: draw the rest of the traffic dimmed behind it. Off by default. */
  readonly allTraffic?: Store<boolean>;
  /** Each change fits the whole selected payment into the view, however dense. */

  readonly fit?: Store<number>;
  /** Numbered freeze-frame steps by seq. */
  readonly steps?: ReadonlyMap<number, number> | null;
  /** Events to fit into view whenever this changes, for example a freeze-frame's first and last step. */
  readonly fitTo?: SeqRange | null;
  /** Receives the seqs of the first and last event in the visible window after each draw. */
  readonly visible?: Store<SeqRange | null>;
  /** Draws messages in flight at the playhead; off under reduced motion. */
  readonly animate?: boolean;
  /**
   * The events of the selected payment's story steps, in order: the step at the playhead is kept in view as the
   * playhead follows, and its arrow is labelled first.
   */
  readonly storySteps?: readonly number[];
}

/** Few enough events to fit a whole run without a selected payment. */
const SMALL_RUN = 400;
/** Events either side of the playhead fitted when there is no payment and the run is long. */
const AROUND = 30;
/** A pointer that moves less than this between down and up is a click, not a drag. */
const CLICK_SLOP = 4;
const WHEEL_ZOOM = 0.0015;

interface Pointer {
  x: number;
  y: number;
}

/**
 * Hosts the canvas and redraws it on playback frames, focus, zoom, theme, and
 * resize, coalesced to one draw per animation frame. Owns the time window:
 * it fits the selected payment, follows the playhead when it leaves the
 * window, and turns wheel, drag, and pinch into zoom and pan.
 */
const NO_STEPS: readonly number[] = [];

/** The window of the end-to-end tests' build, where the timeline exposes what it drew (VITE_LAYOUT_PROBE). */
type ProbeWindow = Window & { __switchyardLayoutProbe?: () => LayoutProbe };

export function Timeline(props: TimelineProps) {
  const { model, index, controller, focus, chain, zoom, theme, payments, lanes, height, onPick, allTraffic, fit, steps = null, fitTo = null, visible, animate = true, storySteps = NO_STEPS } = props;
  const rendererRef = useRef<CanvasTimelineRenderer | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<TimelineViewState | null>(null);
  const onPickRef = useRef(onPick);
  const stepsRef = useRef(steps);
  const storyRef = useRef(storySteps);
  const lanesRef = useRef(lanes);
  const redrawRef = useRef<(() => void) | null>(null);
  const fitRef = useRef<((r: SeqRange) => void) | null>(null);
  const refitRef = useRef<(() => void) | null>(null);
  const fitToRef = useRef(fitTo);
  const [unsupported, setUnsupported] = useState(false);

  useEffect(() => {
    onPickRef.current = onPick;
  }, [onPick]);

  // Steps and lanes change without moving the window, so they do not rebuild the renderer.
  useEffect(() => {
    stepsRef.current = steps;
    redrawRef.current?.();
  }, [steps]);
  useEffect(() => {
    lanesRef.current = lanes;
    redrawRef.current?.();
  }, [lanes]);
  useEffect(() => {
    storyRef.current = storySteps;
    redrawRef.current?.();
  }, [storySteps]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (canvas === null || wrap === null) return;
    const ctx = canvas.getContext("2d");
    if (ctx === null) {
      setUnsupported(true);
      return;
    }
    const renderer = new CanvasTimelineRenderer(ctx, offscreenLayer());
    rendererRef.current = renderer;
    // The end-to-end tests read what the timeline drew. The flag is a build-time constant that
    // only their build sets, so a production bundle has neither this hook nor the global.
    if (import.meta.env.VITE_LAYOUT_PROBE === "1") (window as ProbeWindow).__switchyardLayoutProbe = () => renderer.layoutProbe();
    renderer.setModel(model);
    const vp = new TimelineViewport(model.startNs, model.endNs);
    // Read on the first draw, not here: reading the theme's tokens forces a style pass, which on mount would add to
    // the task that commits the page.
    let palette: TimelinePalette | null = null;
    // The names of the traffic, rebuilt when another payment is selected.
    let trafficTxn = controller.frame.selectedTxn;
    let traffic = new RunTraffic(model, payments.of(trafficTxn));
    let pending = 0;
    let seen: { seq: number; playing: boolean; txn: bigint | null } = { seq: -1, playing: false, txn: null };
    let base = zoom.get();
    let width = 1;
    let fittedTxn: bigint | null | undefined;
    let lastPosition = Number.NaN;
    /** Plot x the next zoom keeps still, set by the wheel and pinch; null means the playhead or centre. */
    let anchor: number | null = null;
    let chainSeq: number | ReadonlyMap<number, number> | null = null;
    let chainSet: ReadonlySet<number> | null = null;
    /** The time axis of the current fit: breaks where the payment (or a freeze-frame's chain) is idle. */
    let warp = TimeWarp.IDENTITY;
    /** The part of a busy payment the view shows, or null when it shows the whole payment (paymentFit). */
    let part: PaymentWindow | null = null;
    /** Set by "Fit the payment": the whole payment, however busy, until another payment or a freeze-frame. */
    let whole = false;
    const apply = (fit: ViewFit) => {
      warp = fit.warp;
      part = fit.window ?? null;
      vp.setBounds(warp.u(model.startNs), warp.u(model.endNs));
      vp.fit(fit.from, fit.to);
    };
    const linear = (from: number, to: number) => {
      apply({ warp: TimeWarp.IDENTITY, from, to });
    };

    const paymentEvents = (txn: bigint | null) => (txn === null ? null : index.eventsOf(txn));
    /**
     * Fits the selected payment around the playhead (paymentFit: the whole payment, or the window of a busy one),
     * the whole of it after "Fit the payment" (wholeFit), or without one the run or the events around the playhead.
     */
    const refit = () => {
      const f = controller.frame;
      const events = paymentEvents(f.selectedTxn);
      if (fittedTxn !== f.selectedTxn) whole = false;
      fittedTxn = f.selectedTxn;
      base = zoom.get();
      // The playhead's time is never inside a break.
      const at = events === null ? undefined : model.timeAt(f.seq);
      const source = onLanes(model, lanesRef.current, f.selectedTxn, traffic);
      const range = events === null ? null : (whole ? wholeFit : paymentFit)(source, events, vp.plotWidth, at);
      if (range !== null) {
        apply(range);
      } else if (model.length <= SMALL_RUN) {
        linear(model.startNs, model.endNs);
      } else {
        const s = Math.max(1, f.seq);
        linear(model.timeOf(s - AROUND), model.timeOf(s + AROUND));
      }
      lastPosition = Number.NaN;
    };

    const draw = () => {
      pending = 0;
      const f = controller.frame;
      if (f.selectedTxn !== trafficTxn) {
        trafficTxn = f.selectedTxn;
        traffic = new RunTraffic(model, payments.of(trafficTxn));
      }
      if (f.selectedTxn !== fittedTxn) refit();
      const events = paymentEvents(f.selectedTxn);
      // The picture changes only at events: playback between two events moves
      // nothing on the canvas, so the timeline is drawn at the event rate.
      const position = f.seq;
      const narrated = f.selectedTxn === null ? null : narratedAt(storyRef.current, position);
      // The playhead is its event's own time, in every mode: its line, its time label, and the messages in
      // flight read that one time through the axis.
      const playheadNs = model.timeAt(position);
      // A break holds idle time only: when the playhead's event (another payment's, or a timer of this one)
      // lies in one, the payment's axis is fitted again with the playhead's time kept off every break.
      // A window of a busy payment serves the playhead times it says; outside them the next window is fitted.
      // A story step past the end of the view of a window (after the window's last event) is fitted again too,
      // so the step the caption tells is in view.
      const past = narrated === position && warp.u(playheadNs) > vp.t1;
      const left = part !== null && (past || playheadNs < part.since || playheadNs >= part.until);
      if (fitToRef.current === null && events !== null && (left || warp.breakAt(playheadNs) !== null)) refit();
      if (position !== lastPosition) {
        // Follow the playhead, but within the selected payment (or its window) only, so its
        // story stays framed while playback crosses other traffic.
        let target = playheadNs;
        if (events !== null && events.length > 0) {
          const first = part?.first ?? events[0] ?? 1;
          const last = part?.last ?? events.at(-1) ?? 1;
          target = Math.max(model.timeOf(first), Math.min(model.timeOf(last), playheadNs));
          // The narrated step's event first, so its arrow is in view with the playhead's.
          if (narrated !== null && narrated >= first && narrated <= last) vp.ensureVisible(warp.u(model.timeOf(narrated)), FOLLOW_MARGIN);
        }
        vp.ensureVisible(warp.u(target), FOLLOW_MARGIN);
        lastPosition = position;
      }
      const fseq = focus.get();
      // One set per highlighted chain, so frames between events reuse the drawn scene. A freeze-frame
      // highlights every link between its numbered steps, whichever step is focused.
      const frozenSteps = stepsRef.current;
      const chainOf = !chain.get() ? null : frozenSteps !== null && frozenSteps.size > 0 ? frozenSteps : fseq;
      if (chainOf !== chainSeq) {
        chainSeq = chainOf;
        chainSet = chainOf === null ? null : typeof chainOf === "number" ? new Set(index.causalChain(chainOf)) : index.linkingChain([...chainOf.keys()]);
      }
      const v: TimelineViewState = {
        position,
        playheadNs,
        t0: vp.t0,
        nsPerPx: vp.nsPerPx,
        warp,
        lanes: lanesRef.current,
        selectedTxn: f.selectedTxn,
        paymentEvents: events,
        window: part,
        allTraffic: allTraffic?.get() === true,
        focus: fseq,
        chain: chainSet,
        steps: stepsRef.current,
        narrated,
        inFlight: animate,
        traffic,
        palette: (palette ??= readPalette()),
      };
      askFont(v.palette.font);
      viewRef.current = v;
      const stats = renderer.render(v);
      const shown = visible?.get();
      if (visible !== undefined && (shown?.from !== stats.from || shown.to !== stats.to)) visible.set({ from: stats.from, to: stats.to });
    };
    const schedule = () => {
      if (pending === 0) pending = requestAnimationFrame(draw);
    };
    redrawRef.current = schedule;
    // A freeze-frame fits its chain, first step to last, with the idle stretches between the chain's events cut.
    fitRef.current = (r: SeqRange) => {
      const frozen = stepsRef.current;
      const links = frozen === null || frozen.size === 0 ? new Set<number>() : index.linkingChain([...frozen.keys()]);
      // Each seq once: the steps' ends are links too, and a seq listed twice would weigh twice in the segments' widths.
      const chainSeqs = [...new Set([...links, r.from, r.to])].filter((s) => s >= r.from && s <= r.to).sort((a, b) => a - b);
      const fit = chainFit(onLanes(model, lanesRef.current, controller.frame.selectedTxn, traffic), chainSeqs, vp.plotWidth, paymentEvents(controller.frame.selectedTxn) ?? chainSeqs);
      base = zoom.get();
      whole = false;
      if (fit !== null) apply(fit);
      lastPosition = Number.NaN;
      schedule();
    };
    refitRef.current = () => {
      refit();
      schedule();
    };
    let sized = "";
    const resize = () => {
      // The observer's first callback repeats the size the mount just set.
      const size = `${String(wrap.clientWidth)}x${String(wrap.clientHeight)}@${String(window.devicePixelRatio || 1)}`;
      if (size === sized) return;
      sized = size;
      const widened = wrap.clientWidth !== width;
      width = wrap.clientWidth;
      renderer.resize(width, wrap.clientHeight, window.devicePixelRatio || 1);
      vp.setWidth(plotWidthFor(width));
      // Segment widths and a busy payment's window follow the plot's width: a new width fits again.
      if (fittedTxn === undefined || (widened && fitToRef.current === null)) refit();
      else if (widened && fitToRef.current !== null) fitRef.current?.(fitToRef.current);
      // Drawn in the next animation frame, before it is painted, not in the task that mounted or resized the
      // canvas: on load that task also commits the page, and the fit and the labels' layout would lengthen it.
      schedule();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(wrap);
    resize();
    // A viewport rebuilt while a freeze-frame is up fits its steps again.
    if (fitToRef.current !== null) fitRef.current(fitToRef.current);

    const onZoom = () => {
      const head = viewRef.current?.playheadNs;
      const plotX = anchor ?? Math.max(0, Math.min(vp.plotWidth, head === undefined ? 0 : vp.x(warp.u(head))));
      vp.setZoom((FIT_ZOOM * zoom.get()) / base, plotX);
      anchor = null;
      schedule();
    };
    const zoomBy = (factor: number, plotX: number) => {
      anchor = plotX;
      zoom.set(clampZoom(zoom.get() * factor));
      anchor = null;
    };

    // Wheel: vertical zooms around the pointer, horizontal pans. Not passive,
    // so the page does not scroll while the pointer is over the timeline.
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const plotX = e.offsetX - gutterFor(width);
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        vp.panBy(-e.deltaX);
        schedule();
      } else {
        zoomBy(Math.exp(-e.deltaY * WHEEL_ZOOM), plotX);
      }
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });

    // Pointers: one drags to pan, two pinch to zoom, a click without movement picks.
    const pointers = new Map<number, Pointer>();
    let moved = 0;
    let pinch = 0;
    const local = (e: PointerEvent): Pointer => {
      const r = canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const spread = () => {
      const [a, b] = [...pointers.values()];
      return a === undefined || b === undefined ? 0 : Math.hypot(a.x - b.x, a.y - b.y);
    };
    const onDown = (e: PointerEvent) => {
      canvas.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, local(e));
      moved = 0;
      pinch = spread();
    };
    // A note under the pointer says what it stands for, in full, in the canvas's tooltip: a hidden-labels note names
    // what it leaves out, a note in its short form ("Credit →") reads whole.
    const hint = (p: Pointer) => {
      const title = renderer.noteTipAt(p.x, p.y) ?? "";
      if (canvas.title !== title) canvas.title = title;
    };
    const onMove = (e: PointerEvent) => {
      const prev = pointers.get(e.pointerId);
      if (prev === undefined) {
        hint(local(e));
        return;
      }
      const p = local(e);
      pointers.set(e.pointerId, p);
      if (pointers.size >= 2) {
        const now = spread();
        const [a, b] = [...pointers.values()];
        if (pinch > 0 && now > 0 && a !== undefined && b !== undefined) zoomBy(now / pinch, (a.x + b.x) / 2 - gutterFor(width));
        pinch = now;
        moved += CLICK_SLOP;
        return;
      }
      const dx = p.x - prev.x;
      moved += Math.abs(dx) + Math.abs(p.y - prev.y);
      if (moved > CLICK_SLOP && dx !== 0) {
        vp.panBy(dx);
        schedule();
      }
    };
    const onUp = (e: PointerEvent) => {
      const p = pointers.get(e.pointerId);
      pointers.delete(e.pointerId);
      pinch = spread();
      const v = viewRef.current;
      if (p === undefined || moved > CLICK_SLOP || v === null || pointers.size > 0) return;
      const seq = renderer.hitTest(p.x, p.y, v);
      if (seq !== null) onPickRef.current(seq);
    };
    const onCancel = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
    };
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerup", onUp);
    canvas.addEventListener("pointercancel", onCancel);

    // Labels are drawn in the self-hosted mono face. A canvas does not ask
    // for a web font by itself, so ask for it, and once any face has loaded
    // measure the labels again: boxes sized for the fallback face would cut
    // or overlap the real glyphs.
    let live = true;
    const remeasure = () => {
      if (!live) return;
      renderer.clearTextCache();
      schedule();
    };
    // Asked for on the first draw, which reads the palette (and the face's name).
    let fontAsked = false;
    const askFont = (font: string) => {
      if (fontAsked || !("fonts" in document)) return;
      fontAsked = true;
      void document.fonts.load(`600 11px ${font}`).then(remeasure, remeasure);
    };
    if ("fonts" in document) document.fonts.addEventListener("loadingdone", remeasure);
    const offs = [
      // Playback emits a frame on every animation frame; only a new event, a
      // pause, or another payment changes what is drawn.
      controller.subscribe((f) => {
        if (f.seq === seen.seq && f.playing === seen.playing && f.selectedTxn === seen.txn) return;
        seen = { seq: f.seq, playing: f.playing, txn: f.selectedTxn };
        schedule();
      }),
      // A picked event, from a list or a freeze-frame step, comes into view.
      focus.subscribe(() => {
        const s = focus.get();
        if (s !== null && s >= 1) vp.ensureVisible(warp.u(model.timeOf(s)), 0.04, 0.5);
        schedule();
      }),
      chain.subscribe(schedule),
      zoom.subscribe(onZoom),
      allTraffic?.subscribe(schedule) ?? (() => undefined),
      fit?.subscribe(() => {
        whole = true;
        refit();
        schedule();
      }) ?? (() => undefined),
      theme.subscribe(() => {
        palette = null;
        schedule();
      }),
    ];
    return () => {
      live = false;
      if ("fonts" in document) document.fonts.removeEventListener("loadingdone", remeasure);
      ro.disconnect();
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointercancel", onCancel);
      if (pending !== 0) cancelAnimationFrame(pending);
      for (const off of offs) off();
      rendererRef.current = null;
      if (import.meta.env.VITE_LAYOUT_PROBE === "1") delete (window as ProbeWindow).__switchyardLayoutProbe;
      redrawRef.current = null;
      fitRef.current = null;
      refitRef.current = null;
    };
  }, [model, index, controller, focus, chain, zoom, theme, payments, allTraffic, fit, animate, visible]);

  // Declared after the effect that builds the viewport, so on mount it fits the new one.
  const fitFrom = fitTo?.from ?? 0;
  const fitUntil = fitTo?.to ?? 0;
  useEffect(() => {
    const was = fitToRef.current;
    fitToRef.current = fitFrom > 0 ? { from: fitFrom, to: fitUntil } : null;
    if (fitToRef.current !== null) fitRef.current?.(fitToRef.current);
    // Leaving a freeze-frame, the payment's own view comes back: its axis breaks fit the payment, not the chain.
    else if (was !== null) refitRef.current?.();
  }, [fitFrom, fitUntil]);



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
