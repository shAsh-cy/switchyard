import type { PaymentModels } from "../payment/models.ts";
import type { PlaybackController, PlaybackFrame } from "../playback/controller.ts";
import { Store } from "../session/store.ts";
import type { Box } from "../geometry.ts";
import type { TraceDecoder } from "../trace/decoder.ts";
import { MAX_MOTION_FRAMES, transitionMs } from "./motion.ts";
import type { YardPalette, YardRenderer } from "./renderer.ts";
import { YardScene, type SceneFrame, type YardHit, type YardSpot } from "./scene.ts";

/** The car (by PaymentModel.cars index) and the station (by node) selected, shared with the train graph. */
export interface YardSelection {
  readonly car: number | null;
  readonly node: number | null;
}

export const NO_SELECTION: YardSelection = { car: null, node: null };

/** What the yard's view shows around the canvas: the payment drawn, and the text alternative of the frame drawn. */
export interface YardView {
  /** The selected payment, or null when none is selected. */
  readonly txn: bigint | null;
  /** What the event at the playhead did to the yard (YardScene.lead), or "" before the first event. */
  readonly lead: string;
  /** What is on every section, at every station, and on the panel. */
  readonly description: readonly string[];
  /** The stations and cars of the frame drawn, each a control over the canvas for the keyboard. */
  readonly spots: readonly YardSpot[];
  /** The corner the yard keeps free for the control that opens its key (YardGeometry.key), or null without a scene. */
  readonly key: Box | null;
}

/** What the yard reads besides the playback controller and the payment models. */
export interface YardSources {
  /** The event the recorder inspects, shared with the train graph (RecorderSession.focus): the yard's selection. */
  readonly focus: Store<number | null>;
  /** Selects an event for every view of the recorder (RecorderSession.select): moves the playhead to it and focuses it. */
  readonly select: (seq: number) => void;
  readonly decoder: TraceDecoder;
}

const NONE: readonly string[] = [];
const NO_SPOTS: readonly YardSpot[] = [];

/**
 * Drives the yard from the playback controller, whose frame loop is the
 * recorder's only one: it builds the selected payment's scene when the
 * payment or the width changes, and when the playhead reaches an event
 * that changes the yard's picture it moves the yard from the frame drawn
 * to the new one (ADR 0025), from the controller's loop, or steps without
 * motion when motion is off (prefers-reduced-motion), on a seek, or when
 * the next event comes too soon. It also keeps the yard's selection in step
 * with the recorder's focus, so the yard and the train graph select the same
 * message or actor. Views subscribe to `view`; nothing here reads the DOM.
 */
export class YardStage {
  readonly view = new Store<YardView>({ txn: null, lead: "", description: NONE, spots: NO_SPOTS, key: null });
  private readonly controller: PlaybackController;
  private readonly models: PaymentModels;
  private readonly src: YardSources;
  private renderer: YardRenderer | null = null;
  private stops: (() => void)[] = [];
  private scene: YardScene | null = null;
  private width = 0;
  private dpr = 1;
  private txn: bigint | null = null;
  private motion = true;
  /** The frame on screen when at rest, and the target of the move in progress. */
  private target = -1;
  /** The event the published lead tells. */
  private told = -1;
  /** The move in progress: from frame `from` to `target`, over `duration` ms from `start` (null until its first frame). */
  private from: SceneFrame | null = null;
  private start: number | null = null;
  private duration = 0;

  constructor(controller: PlaybackController, models: PaymentModels, src: YardSources) {
    this.controller = controller;
    this.models = models;
    this.src = src;
  }

  attach(renderer: YardRenderer): void {
    this.detach();
    this.renderer = renderer;
    this.stops = [this.controller.subscribe(this.onFrame), this.controller.animate(this.step), this.src.focus.subscribe(this.onFocus)];
    this.rebuild();
  }

  /** The scene drawn now: the selected payment at the yard's width, or null without one. The key cuts its samples from it. */
  shown(): YardScene | null {
    return this.scene;
  }

  detach(): void {
    for (const stop of this.stops) stop();
    this.stops = [];
    this.renderer = null;
    this.from = null;
  }

  /** The width the yard gets, in CSS pixels; the height follows from the geometry. */
  resize(width: number, dpr: number): void {
    const w = Math.floor(width);
    if (w === this.width && dpr === this.dpr) return;
    this.width = w;
    this.dpr = dpr;
    this.rebuild();
  }

  setPalette(palette: YardPalette): void {
    this.renderer?.setPalette(palette);
    this.rest();
  }

  /** Off under prefers-reduced-motion: the yard steps between pictures without travel. */
  setMotion(on: boolean): void {
    this.motion = on;
    if (!on && this.from !== null) this.rest();
  }

  /**
   * Selects what is at (x, y) on the yard, in CSS pixels, through the
   * recorder's shared selection: a car's send, or a station's latest event of
   * the payment at the playhead. Empty track selects nothing.
   */
  select(x: number, y: number): void {
    const scene = this.scene;
    if (scene === null) return;
    const hit = scene.hit(scene.all()[this.target] ?? scene.at(this.controller.frame.seq), x, y);
    if (hit !== null) this.selectHit(hit);
  }

  /** Selects a car or a station as a click on it does: the view's controls over the canvas call it from the keyboard. */
  selectHit(hit: YardHit): void {
    const seq = this.resolve(hit);
    if (seq !== null) this.src.select(seq);
  }

  private resolve(hit: YardHit): number | null {
    const scene = this.scene;
    if (scene === null) return null;
    if (hit.kind === "car") return hit.car.send;
    const frames = scene.model.frames;
    for (let i = scene.indexAt(this.controller.frame.seq); i > 0; i--) {
      const s = frames[i]?.seq ?? 0;
      if (this.src.decoder.node(s) === hit.node) return s;
    }
    return null;
  }

  private readonly onFrame = (f: PlaybackFrame): void => {
    if (f.selectedTxn !== this.txn) {
      this.rebuild();
      return;
    }
    const scene = this.scene;
    if (scene === null) return;
    const next = scene.indexAt(f.seq);
    if (next === this.target) {
      if (f.seq !== this.told) this.publish();
      return;
    }
    const ahead = next - this.target;
    const duration = this.motion && this.target >= 0 && ahead > 0 && ahead <= MAX_MOTION_FRAMES ? transitionMs(this.controller.dwellMs()) : 0;
    const from = scene.all()[this.target] ?? null;
    this.target = next;
    this.publish();
    if (duration === 0 || from === null) {
      this.rest();
      return;
    }
    // A move that has not finished ends where it was going: the new one starts there.
    this.from = from;
    this.start = null;
    this.duration = duration;
    this.controller.wake();
  };

  /** One frame of the controller's loop: draws the move in progress; returns whether it needs another frame. */
  private readonly step = (now: number): boolean => {
    const from = this.from;
    const to = this.scene?.all()[this.target];
    if (from === null || to === undefined) return false;
    this.start ??= now;
    const t = (now - this.start) / this.duration;
    if (t >= 1) {
      this.rest();
      return false;
    }
    this.renderer?.render(to, from, t);
    return true;
  };

  private readonly onFocus = (): void => {
    this.renderer?.setSelection(this.selection());
    // A move in progress draws the new selection on its next frame.
    if (this.from === null) this.rest();
  };

  /** The car or station the recorder's focus names: the car the focused event sends or delivers, else its station. */
  private selection(): YardSelection {
    const seq = this.src.focus.get();
    const model = this.scene?.model;
    if (seq === null || model === undefined || seq < 1 || seq > this.src.decoder.length) return NO_SELECTION;
    const car = model.cars.find((c) => c.send === seq || c.end === seq);
    if (car !== undefined) return { car: car.id, node: null };
    const node = this.src.decoder.node(seq);
    return model.station(node) === undefined ? NO_SELECTION : { car: null, node };
  }

  private rebuild(): void {
    const f = this.controller.frame;
    this.txn = f.selectedTxn;
    const model = this.models.of(this.txn);
    this.scene = model === null || this.width <= 0 ? null : new YardScene(model, this.width);
    this.target = this.scene?.indexAt(f.seq) ?? -1;
    this.renderer?.resize(this.width, this.scene?.geometry.height ?? 0, this.dpr);
    this.renderer?.setScene(this.scene);
    this.renderer?.setSelection(this.selection());
    this.publish();
    this.rest();
  }

  /** Ends any move and draws the target frame at rest. */
  private rest(): void {
    this.from = null;
    this.start = null;
    const to = this.scene?.all()[this.target];
    if (to !== undefined) this.renderer?.render(to, null, 1);
  }

  private publish(): void {
    const seq = this.controller.frame.seq;
    const frame = this.scene?.all()[this.target];
    const description = frame?.description ?? NONE;
    const spots = frame?.spots ?? NO_SPOTS;
    const lead = this.scene?.lead(seq) ?? "";
    const key = this.scene?.geometry.key ?? null;
    this.told = seq;
    const v = this.view.get();
    if (v.txn !== this.txn || v.description !== description || v.lead !== lead || v.spots !== spots || v.key !== key) this.view.set({ txn: this.txn, lead, description, spots, key });
  }
}
