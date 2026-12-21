import { narratedAt } from "../narration/position.ts";
import type { PaymentModels } from "../payment/models.ts";
import { RunTraffic } from "../payment/traffic.ts";
import type { PlaybackController, PlaybackFrame } from "../playback/controller.ts";
import { Store } from "../session/store.ts";
import type { TraceIndex } from "../state/traceIndex.ts";
import { chainFit, onLanes, paymentFit, wholeFit, type FitSource, type PaymentWindow, type ViewFit } from "./fit.ts";
import type { Lane, TimelineModel } from "./model.ts";
import { gutterFor, plotWidthFor } from "./plotGeometry.ts";
import type { RenderStats, TimelinePalette, TimelineViewState } from "./renderer.ts";
import { FIT_ZOOM, FOLLOW_MARGIN, TimelineViewport, clampZoom, type SeqRange } from "./viewport.ts";
import { TimeWarp } from "./warp.ts";

/** What the view draws with: a canvas renderer (CanvasTimelineRenderer). */
export interface TimelineCanvas {
  setModel(model: TimelineModel | null): void;
  resize(cssWidth: number, cssHeight: number, dpr: number): void;
  render(v: TimelineViewState): RenderStats;
  hitTest(x: number, y: number, v: TimelineViewState): number | null;
  noteTipAt(x: number, y: number): string | null;
  clearTextCache(): void;
  /** Messages in flight in the last frame: while there are some, frames between two events move them. */
  readonly flying: number;
}

/** What the view needs from the page around the canvas. */
export interface TimelineHost {
  /** The theme's colours and the labels' font: read on the first draw and after the theme changes. */
  palette(): TimelinePalette;
  /** Called once, on the first draw, with the labels' font, so the page can ask the browser for that face. */
  usesFont(font: string): void;
}

/** The recorder's state the train graph shows and changes. */
export interface TimelineSources {
  readonly model: TimelineModel;
  readonly index: Pick<TraceIndex, "eventsOf" | "causalChain" | "linkingChain">;
  /** The recorder's playback, whose frame loop is the only one: the view draws from it (PlaybackController.animate). */
  readonly controller: PlaybackController;
  /** The event the recorder inspects (RecorderSession.focus), ringed and kept in view. */
  readonly focus: Store<number | null>;
  /** Whether the focused event's causal chain is highlighted. */
  readonly chain: Store<boolean>;
  /** Zoom level; the value when the view was last fitted means "fit". */
  readonly zoom: Store<number>;
  /** The theme: a change reads the palette again. */
  readonly theme: { subscribe(listener: () => void): () => void };
  /** The run's payment models: the selected payment's messages and events are named from its shared model. */
  readonly payments: Pick<PaymentModels, "of">;
  /** With a selected payment: draw the rest of the traffic dimmed behind it. */
  readonly allTraffic: Store<boolean>;
  /** Each change fits the whole selected payment into the view, however dense ("Fit the payment"). */
  readonly fitRequests: Store<number>;
  /** Receives the seqs of the first and last event in the visible window after each draw. */
  readonly visible: Store<SeqRange | null>;
  /** Selects an event for every view of the recorder (RecorderSession.select). */
  readonly select: (seq: number) => void;
}

/** What the recorder gives the view besides its sources, as it changes. */
export interface TimelineScene {
  readonly lanes: readonly Lane[];
  /** Numbered freeze-frame steps by seq. */
  readonly steps: ReadonlyMap<number, number> | null;
  /**
   * The events of the selected payment's story steps, in order: the step at the playhead is kept in view as the
   * playhead follows, and its arrow is labelled first.
   */
  readonly storySteps: readonly number[];
  /** Events to fit into view, a freeze-frame's first and last step, or null. */
  readonly fitTo: SeqRange | null;
  /** Draws messages in flight, moving while playing; off under reduced motion. */
  readonly motion: boolean;
}

/** What the axis of the view shows, for the legend under it, published after each fit and resize. */
export interface TimelineLayout {
  /** The axis cuts idle time (axis breaks). */
  readonly breaks: boolean;
  /** A node-down or partition period of the payment's lanes falls within the payment. */
  readonly bands: boolean;
  /** Width of the plot in CSS pixels; 0 before the canvas is sized. */
  readonly plotWidth: number;
}

/** Few enough events to fit a whole run without a selected payment. */
const SMALL_RUN = 400;
/** Events either side of the playhead fitted when there is no payment and the run is long. */
const AROUND = 30;
/** A pointer that moves less than this between down and up is a click, not a drag. */
const CLICK_SLOP = 4;
const WHEEL_ZOOM = 0.0015;
/** A picked event outside this share of the plot at either edge is brought into view, at PICK_AT of the plot. */
const PICK_MARGIN = 0.04;
const PICK_AT = 0.5;

const NO_STEPS: readonly number[] = [];
const NO_LANES: readonly Lane[] = [];
const NO_LAYOUT: TimelineLayout = { breaks: false, bands: false, plotWidth: 0 };

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

interface Pointer {
  x: number;
  y: number;
}

/**
 * The train graph's state and behaviour, apart from the canvas element:
 * it owns the time window (it fits the selected payment, follows the
 * playhead when it leaves the window, and turns wheel, drag, and pinch into
 * zoom and pan), and it draws from the playback controller's frame loop,
 * the recorder's only one (ADR 0025): a change marks the view dirty and
 * wakes the loop, and the loop's next frame draws it once. While playing, a
 * frame between two events moves the messages in flight and copies the
 * rest of the picture (ADR 0028). The view's component attaches a renderer
 * and passes pointer input and sizes; nothing here reads the DOM.
 */
export class TimelineView {
  /** The axis the view shows, for the legend. */
  readonly layout = new Store<TimelineLayout>(NO_LAYOUT);
  private readonly src: TimelineSources;
  private readonly model: TimelineModel;
  private readonly vp: TimelineViewport;
  private renderer: TimelineCanvas | null = null;
  private host: TimelineHost | null = null;
  private stops: (() => void)[] = [];
  private palette: TimelinePalette | null = null;
  private fontAsked = false;
  private dirty = false;
  /** The controller's position the last frame was drawn at, and the event, play state and payment it was on. */
  private drawnAt = Number.NaN;
  private seenSeq = -1;
  private seenPlaying = false;
  private seenTxn: bigint | null = null;

  private lanes: readonly Lane[] = NO_LANES;
  private steps: ReadonlyMap<number, number> | null = null;
  private storySteps: readonly number[] = NO_STEPS;
  private fitTo: SeqRange | null = null;
  private motion = true;

  /** The names of the traffic, rebuilt when another payment is selected. */
  private trafficTxn: bigint | null;
  private traffic: RunTraffic;
  private base: number;
  private width = 0;
  private height = 0;
  private dpr = 0;
  private fittedTxn: bigint | null | undefined;
  private lastPosition = Number.NaN;
  /** Plot x the next zoom keeps still, set by the wheel and pinch; null means the playhead or centre. */
  private anchor: number | null = null;
  private chainSeq: number | ReadonlyMap<number, number> | null = null;
  private chainSet: ReadonlySet<number> | null = null;
  /** The time axis of the current fit: breaks where the payment (or a freeze-frame's chain) is idle. */
  private warp = TimeWarp.IDENTITY;
  /** The part of a busy payment the view shows, or null when it shows the whole payment (paymentFit). */
  private part: PaymentWindow | null = null;
  /** Set by "Fit the payment": the whole payment, however busy, until another payment or a freeze-frame. */
  private whole = false;
  /**
   * The reader moved the window by hand (wheel, drag, pinch, the zoom buttons) since the last fit. A step then keeps
   * that zoom and only pans to keep the playhead in view; otherwise a step whose playhead is out of view fits the
   * payment again, the playhead with it (ADR 0028).
   */
  private manual = false;
  /** The fit reaches past the payment's events to the playhead (ViewFit.widened). */
  private widened = false;
  /** The view drawn last, filled again for each frame; null before the first draw. */
  private view: Mutable<TimelineViewState> | null = null;
  /** A node-down or partition period of the payment's lanes falls within the fitted payment. */
  private bands = false;
  /**
   * Whether the graph draws: its canvas is on screen and the page has had its first idle moment (Timeline.tsx). While
   * it does not, the loop's step leaves the view dirty and the fit a new size asks for waits, so the first frame
   * on screen draws the current event at once.
   */
  private shown = true;
  private fitPending = false;

  private readonly pointers = new Map<number, Pointer>();
  private moved = 0;
  private pinch = 0;

  constructor(src: TimelineSources) {
    this.src = src;
    this.model = src.model;
    this.vp = new TimelineViewport(src.model.startNs, src.model.endNs);
    this.trafficTxn = src.controller.frame.selectedTxn;
    this.traffic = new RunTraffic(src.model, src.payments.of(this.trafficTxn));
    this.base = src.zoom.get();
  }

  /** Starts drawing on `renderer` from the controller's frame loop. */
  attach(renderer: TimelineCanvas, host: TimelineHost): void {
    this.detach();
    this.renderer = renderer;
    this.host = host;
    // A new renderer has no size yet, and the theme may have changed while detached.
    this.width = 0;
    this.height = 0;
    this.dpr = 0;
    this.palette = null;
    renderer.setModel(this.model);
    const s = this.src;
    this.stops = [
      s.controller.subscribe(this.onFrame),
      s.controller.animate(this.step),
      s.focus.subscribe(this.onFocus),
      s.chain.subscribe(this.invalidate),
      s.zoom.subscribe(this.onZoom),
      s.allTraffic.subscribe(this.invalidate),
      s.fitRequests.subscribe(this.onFitRequest),
      s.theme.subscribe(this.onTheme),
    ];
    this.invalidate();
  }

  detach(): void {
    for (const stop of this.stops) stop();
    this.stops = [];
    this.renderer = null;
    this.host = null;
    this.view = null;
  }

  /** What the recorder shows on the graph: lanes, freeze-frame steps, story steps, the range to fit, and motion. */
  show(scene: TimelineScene): void {
    const was = this.fitTo;
    const fitTo = scene.fitTo !== null && scene.fitTo.from > 0 ? scene.fitTo : null;
    const fitChanged = was?.from !== fitTo?.from || was?.to !== fitTo?.to;
    // Steps and lanes change without moving the window.
    this.lanes = scene.lanes;
    this.steps = scene.steps;
    this.storySteps = scene.storySteps;
    this.motion = scene.motion;
    if (fitChanged) {
      this.fitTo = fitTo;
      if (this.width > 0) {
        if (fitTo !== null) this.fitChain(fitTo);
        // Leaving a freeze-frame, the payment's own view comes back: its axis breaks fit the payment, not the chain.
        else this.refit();
      }
    }
    this.invalidate();
  }

  /**
   * Whether the graph may draw (`shown`): off while its canvas is off screen and before the page's first idle moment,
   * so the first paint and playback below the fold pay for no drawing. Shown again, the next frame draws.
   */
  setShown(shown: boolean): void {
    if (shown === this.shown) return;
    this.shown = shown;
    if (shown) this.invalidate();
  }

  /** The canvas's size in CSS pixels and its device pixel ratio. */
  resize(width: number, height: number, dpr: number): void {
    if (width === this.width && height === this.height && dpr === this.dpr) return;
    const first = this.fittedTxn === undefined;
    const widened = width !== this.width;
    this.width = width;
    this.height = height;
    this.dpr = dpr;
    this.renderer?.resize(width, height, dpr);
    this.vp.setWidth(plotWidthFor(width));
    // Segment widths and a busy payment's window follow the plot's width: a new width fits again, at once when the
    // graph is drawn, else at its next draw.
    if (first || widened) {
      if (this.shown) this.fitForSize(first);
      else this.fitPending = true;
    }
    this.publishLayout();
    this.invalidate();
  }

  /** Fits the payment, or the freeze-frame's chain, to a new size; `first` on the first size. */
  private fitForSize(first: boolean): void {
    if (first || this.fitTo === null) this.refit();
    if (this.fitTo !== null) this.fitChain(this.fitTo);
  }

  /** Forgets measured text after the web fonts load: boxes sized for the fallback face would cut the real glyphs. */
  fontsLoaded(): void {
    this.renderer?.clearTextCache();
    this.invalidate();
  }

  /** The wheel over the canvas: vertical zooms around the pointer at canvas x `x`, horizontal pans. */
  wheel(deltaX: number, deltaY: number, x: number): void {
    if (Math.abs(deltaX) > Math.abs(deltaY)) {
      this.vp.panBy(-deltaX);
      this.manual = true;
      this.invalidate();
    } else {
      this.zoomBy(Math.exp(-deltaY * WHEEL_ZOOM), x - gutterFor(this.width));
    }
  }

  /** A pointer goes down at (x, y), in CSS pixels of the canvas: one drags to pan, two pinch to zoom. */
  pointerDown(id: number, x: number, y: number): void {
    this.pointers.set(id, { x, y });
    this.moved = 0;
    this.pinch = this.spread();
  }

  /**
   * A pointer moves. With no button down it hovers: returns what the note under it stands for, in full, for the
   * canvas's tooltip ("" over no note). Dragging, it pans or pinches and returns null.
   */
  pointerMove(id: number, x: number, y: number): string | null {
    const prev = this.pointers.get(id);
    if (prev === undefined) return this.renderer?.noteTipAt(x, y) ?? "";
    const dx = x - prev.x;
    const dy = y - prev.y;
    prev.x = x;
    prev.y = y;
    if (this.pointers.size >= 2) {
      const now = this.spread();
      const [a, b] = this.pointers.values();
      if (this.pinch > 0 && now > 0 && a !== undefined && b !== undefined) this.zoomBy(now / this.pinch, (a.x + b.x) / 2 - gutterFor(this.width));
      this.pinch = now;
      // A pinch is never a click.
      this.moved += CLICK_SLOP + 1;
      return null;
    }
    this.moved += Math.abs(dx) + Math.abs(dy);
    if (this.moved > CLICK_SLOP && dx !== 0) {
      this.vp.panBy(dx);
      this.manual = true;
      this.invalidate();
    }
    return null;
  }

  /** A pointer goes up: a click without movement selects the event under it. */
  pointerUp(id: number): void {
    const p = this.pointers.get(id);
    this.pointers.delete(id);
    this.pinch = this.spread();
    const v = this.view;
    if (p === undefined || this.moved > CLICK_SLOP || v === null || this.pointers.size > 0) return;
    const seq = this.renderer?.hitTest(p.x, p.y, v) ?? null;
    if (seq !== null) this.src.select(seq);
  }

  pointerCancel(id: number): void {
    this.pointers.delete(id);
  }

  private spread(): number {
    const [a, b] = this.pointers.values();
    return a === undefined || b === undefined ? 0 : Math.hypot(a.x - b.x, a.y - b.y);
  }

  private readonly invalidate = (): void => {
    this.dirty = true;
    if (this.renderer !== null) this.src.controller.wake();
  };

  // Playback reports a frame on every animation frame; only a new event, a pause, or another payment changes the
  // scene. Frames between events move the messages in flight (step).
  private readonly onFrame = (f: PlaybackFrame): void => {
    if (f.seq === this.seenSeq && f.playing === this.seenPlaying && f.selectedTxn === this.seenTxn) return;
    this.seenSeq = f.seq;
    this.seenPlaying = f.playing;
    this.seenTxn = f.selectedTxn;
    this.invalidate();
  };

  /** One frame of the controller's loop: draws when something changed, or when messages in flight move. */
  private readonly step = (): boolean => {
    const f = this.src.controller.frame;
    // While playing, the messages in flight move between events: a frame draws them where they now are. With none in
    // flight, the next one can only start at the next event.
    const flying = this.renderer?.flying ?? 0;
    if (this.motion && f.playing && (flying > 0 ? f.position !== this.drawnAt : Math.floor(f.position) !== Math.floor(this.drawnAt))) this.dirty = true;
    if (this.dirty && this.shown) this.draw();
    // The controller keeps its loop running while it plays; a change wakes it again.
    return false;
  };

  /** A picked event, from a list or a freeze-frame step, comes into view. */
  private readonly onFocus = (): void => {
    const s = this.src.focus.get();
    if (s !== null && s >= 1) this.vp.ensureVisible(this.warp.u(this.model.timeOf(s)), PICK_MARGIN, PICK_AT);
    this.invalidate();
  };

  private readonly onZoom = (): void => {
    const head = this.view?.playheadNs ?? null;
    const plotX = this.anchor ?? Math.max(0, Math.min(this.vp.plotWidth, head === null ? 0 : this.vp.x(this.warp.u(head))));
    this.vp.setZoom((FIT_ZOOM * this.src.zoom.get()) / this.base, plotX);
    this.anchor = null;
    this.manual = true;
    this.invalidate();
  };

  private readonly onFitRequest = (): void => {
    this.whole = true;
    this.refit();
    this.invalidate();
  };

  private readonly onTheme = (): void => {
    this.palette = null;
    this.invalidate();
  };

  private zoomBy(factor: number, plotX: number): void {
    this.anchor = plotX;
    this.src.zoom.set(clampZoom(this.src.zoom.get() * factor));
    this.anchor = null;
  }

  private paymentEvents(txn: bigint | null): readonly number[] | null {
    return txn === null ? null : this.src.index.eventsOf(txn);
  }

  /** The selected payment's view as the fits read it: its lanes' periods, its messages, and the names drawn. */
  private source(txn: bigint | null): FitSource {
    return onLanes(this.model, this.lanes, txn, this.traffic);
  }

  private apply(fit: ViewFit, source: FitSource | null, events: readonly number[] | null): void {
    this.warp = fit.warp;
    this.part = fit.window ?? null;
    this.widened = fit.widened === true;
    this.vp.setBounds(this.warp.u(this.model.startNs), this.warp.u(this.model.endNs));
    this.vp.fit(fit.from, fit.to);
    this.publishLayout(source, events);
  }

  private linear(from: number, to: number): void {
    this.apply({ warp: TimeWarp.IDENTITY, from, to }, null, null);
  }

  /** Publishes what the axis shows for the legend, when it changed. */
  private publishLayout(source?: FitSource | null, events?: readonly number[] | null): void {
    if (source !== undefined) this.bands = source !== null && events != null && hasBands(source, events);
    const breaks = this.warp.breaks.length > 0;
    const plotWidth = this.width > 0 ? this.vp.plotWidth : 0;
    const l = this.layout.get();
    if (l.breaks !== breaks || l.bands !== this.bands || l.plotWidth !== plotWidth) this.layout.set({ breaks, bands: this.bands, plotWidth });
  }

  private nameTraffic(txn: bigint | null): void {
    if (txn === this.trafficTxn) return;
    this.trafficTxn = txn;
    this.traffic = new RunTraffic(this.model, this.src.payments.of(txn));
  }

  /**
   * Fits the selected payment around the playhead (paymentFit: the whole payment, or the window of a busy one),
   * the whole of it after "Fit the payment" (wholeFit), or without one the run or the events around the playhead.
   */
  private refit(): void {
    const f = this.src.controller.frame;
    this.nameTraffic(f.selectedTxn);
    const events = this.paymentEvents(f.selectedTxn);
    if (this.fittedTxn !== f.selectedTxn) this.whole = false;
    this.fittedTxn = f.selectedTxn;
    this.base = this.src.zoom.get();
    this.manual = false;
    // The playhead's time is never inside a break.
    const at = events === null ? undefined : this.model.timeAt(f.seq);
    const source = this.source(f.selectedTxn);
    const range = events === null ? null : (this.whole ? wholeFit : paymentFit)(source, events, this.vp.plotWidth, at);
    if (range !== null) {
      this.apply(range, source, events);
    } else if (this.model.length <= SMALL_RUN) {
      this.linear(this.model.startNs, this.model.endNs);
    } else {
      const s = Math.max(1, f.seq);
      this.linear(this.model.timeOf(s - AROUND), this.model.timeOf(s + AROUND));
    }
    this.lastPosition = Number.NaN;
  }

  /** A freeze-frame fits its chain, first step to last, with the idle stretches between the chain's events cut. */
  private fitChain(r: SeqRange): void {
    const frozen = this.steps;
    const txn = this.src.controller.frame.selectedTxn;
    this.nameTraffic(txn);
    const links = frozen === null || frozen.size === 0 ? new Set<number>() : this.src.index.linkingChain([...frozen.keys()]);
    // Each seq once: the steps' ends are links too, and a seq listed twice would weigh twice in the segments' widths.
    const chainSeqs = [...new Set([...links, r.from, r.to])].filter((s) => s >= r.from && s <= r.to).sort((a, b) => a - b);
    const events = this.paymentEvents(txn) ?? chainSeqs;
    const source = this.source(txn);
    const fit = chainFit(source, chainSeqs, this.vp.plotWidth, events);
    this.base = this.src.zoom.get();
    this.whole = false;
    this.manual = false;
    if (fit !== null) this.apply(fit, source, events);
    this.lastPosition = Number.NaN;
  }

  private draw(): void {
    const renderer = this.renderer;
    const host = this.host;
    this.dirty = false;
    if (renderer === null || host === null || this.width <= 0) return;
    const model = this.model;
    const vp = this.vp;
    const f = this.src.controller.frame;
    this.nameTraffic(f.selectedTxn);
    if (this.fitPending) {
      this.fitPending = false;
      this.fitForSize(true);
    }
    if (f.selectedTxn !== this.fittedTxn) this.refit();
    const events = this.paymentEvents(f.selectedTxn);
    // The scene changes only at events: the current event is the playhead's.
    const position = f.seq;
    const narrated = f.selectedTxn === null ? null : narratedAt(this.storySteps, position);
    // The playhead is its event's own time, in every mode: its line and its time label read that one time through
    // the axis. The messages in flight move on from it while playing (moving).
    const playheadNs = model.timeAt(position);
    // A break holds idle time only: when the playhead's event (another payment's, or a timer of this one)
    // lies in one, the payment's axis is fitted again with the playhead's time kept off every break.
    // A window of a busy payment serves the playhead times it says; outside them the next window is fitted.
    // A story step past the end of the view of a window (after the window's last event) is fitted again too,
    // so the step the caption tells is in view.
    // A window not moved by hand is fitted again when the playhead is out of view (before the payment's first
    // event, or after its last), so the fit takes the playhead in (playheadFit), and when the playhead comes back
    // among the payment's events after such a fit, so the payment fills the plot again.
    const part = this.part;
    const past = narrated === position && this.warp.u(playheadNs) > vp.t1;
    const left = part !== null && (past || playheadNs < part.since || playheadNs >= part.until);
    const auto = !this.manual && (!inView(vp, this.warp.u(playheadNs)) || (this.widened && among(model, events, playheadNs)));
    if (this.fitTo === null && events !== null && (left || auto || this.warp.breakAt(playheadNs) !== null)) this.refit();
    if (position !== this.lastPosition) {
      // Follow the playhead, but within the selected payment (or its window) only, so its story stays framed while
      // playback crosses other traffic. A window moved by hand follows the playhead itself, so it stays in view.
      let target = playheadNs;
      if (events !== null && events.length > 0 && !this.manual) {
        const first = this.part?.first ?? events[0] ?? 1;
        const last = this.part?.last ?? events.at(-1) ?? 1;
        target = Math.max(model.timeOf(first), Math.min(model.timeOf(last), playheadNs));
        // The narrated step's event first, so its arrow is in view with the playhead's.
        if (narrated !== null && narrated >= first && narrated <= last) vp.ensureVisible(this.warp.u(model.timeOf(narrated)), FOLLOW_MARGIN);
      }
      vp.ensureVisible(this.warp.u(target), FOLLOW_MARGIN);
      this.lastPosition = position;
    }
    const fseq = this.src.focus.get();
    // One set per highlighted chain, so frames between events reuse the drawn scene. A freeze-frame
    // highlights every link between its numbered steps, whichever step is focused.
    const frozen = this.steps;
    const chainOf = !this.src.chain.get() ? null : frozen !== null && frozen.size > 0 ? frozen : fseq;
    if (chainOf !== this.chainSeq) {
      this.chainSeq = chainOf;
      this.chainSet = chainOf === null ? null : typeof chainOf === "number" ? new Set(this.src.index.causalChain(chainOf)) : this.src.index.linkingChain([...chainOf.keys()]);
    }
    if (this.palette === null) {
      this.palette = host.palette();
      if (!this.fontAsked) {
        this.fontAsked = true;
        host.usesFont(this.palette.font);
      }
    }
    const v = (this.view ??= { position, playheadNs, t0: vp.t0, nsPerPx: vp.nsPerPx, lanes: this.lanes, selectedTxn: null, paymentEvents: null, allTraffic: false, focus: null, chain: null, steps: null, inFlight: this.motion, traffic: this.traffic, palette: this.palette });
    v.position = position;
    v.playheadNs = playheadNs;
    v.t0 = vp.t0;
    v.nsPerPx = vp.nsPerPx;
    v.warp = this.warp;
    v.lanes = this.lanes;
    v.selectedTxn = f.selectedTxn;
    v.paymentEvents = events;
    v.window = this.part;
    v.allTraffic = this.src.allTraffic.get();
    v.focus = fseq;
    v.chain = this.chainSet;
    v.steps = frozen;
    v.narrated = narrated;
    v.inFlight = this.motion;
    v.moving = f.playing ? Math.max(position, f.position) : position;
    v.traffic = this.traffic;
    v.palette = this.palette;
    this.drawnAt = f.position;
    const stats = renderer.render(v);
    const shown = this.src.visible.get();
    if (shown?.from !== stats.from || shown.to !== stats.to) this.src.visible.set({ from: stats.from, to: stats.to });
  }
}

/** Whether time t lies from the first to the last of a payment's events. */
function among(model: TimelineModel, events: readonly number[] | null, t: number): boolean {
  const first = events?.[0];
  const last = events?.at(-1);
  return first !== undefined && last !== undefined && t >= model.timeOf(first) && t <= model.timeOf(last);
}

/** Whether axis position `u` lies within the viewport's window. */
function inView(vp: TimelineViewport, u: number): boolean {
  return u >= vp.t0 && u <= vp.t1;
}

/** Whether a node-down or partition period of the source's lanes overlaps the payment's events. */
function hasBands(source: FitSource, events: readonly number[]): boolean {
  const first = events[0] ?? 0;
  const last = events.at(-1) ?? 0;
  const overlaps = (b: { readonly start: number; readonly end: number }) => b.start <= last && b.end >= first;
  return (source.crashes ?? []).some(overlaps) || (source.partitions ?? []).some(overlaps);
}
