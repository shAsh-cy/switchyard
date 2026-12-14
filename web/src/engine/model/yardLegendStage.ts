import type { StoryId, StoryInfo } from "../../fixtures/catalog.ts";
import { PaymentModel } from "../payment/model.ts";
import { Store } from "../session/store.ts";
import { EngineError, type SimEngine } from "../sim/engine.ts";
import { CheckpointIndex } from "../state/checkpoints.ts";
import { TraceIndex } from "../state/traceIndex.ts";
import { TimelineModel } from "../timeline/model.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import type { YardPalette, YardRenderer } from "../yard/renderer.ts";
import { YardScene } from "../yard/scene.ts";
import { YARD_SIZES } from "../yard/sizes.ts";
import { elementsAt, legendSpots, type LegendSpot, type YardElement } from "./yardLegend.ts";

/** A moment of a bundled story the legend draws: the story's title names it. */
export interface LegendMoment {
  readonly id: StoryId;
  readonly title: string;
}

export type LegendView =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly message: string }
  | {
      readonly kind: "ready";
      readonly moments: readonly LegendMoment[];
      /** Index into moments. */
      readonly moment: number;
      /** The elements of the moment drawn, at the width drawn; empty until the yard has a width. */
      readonly spots: readonly LegendSpot[];
      readonly height: number;
      readonly selected: LegendSpot | null;
      /** The elements some moment shows; the glossary offers to show these. */
      readonly shown: ReadonlySet<YardElement>;
    };

/**
 * The stories the legend draws, and which frame of each: the frame of a
 * clean or a recovering payment that shows the most kinds of element, and
 * the frame of a caught bug where the alarm sounds.
 */
const MOMENTS: readonly { readonly story: StoryId; readonly pick: "most" | "alarm" }[] = [
  { story: "clean", pick: "most" },
  { story: "timeout", pick: "most" },
  { story: "bug", pick: "alarm" },
];

/** The frames are chosen at the recorder's desktop width, so a moment shows the same event at every width. */
const REFERENCE_WIDTH = YARD_SIZES[0].width;

interface Loaded {
  readonly info: LegendMoment;
  readonly model: PaymentModel;
  readonly seq: number;
  readonly elements: ReadonlySet<YardElement>;
}

function modelOf(story: StoryInfo, trace: ArrayBuffer): PaymentModel {
  const d = new BinaryTraceDecoder(trace);
  return new PaymentModel({ decoder: d, index: new TraceIndex(d), model: new TimelineModel(d), checkpoints: new CheckpointIndex(d) }, story.focusTxn);
}

/** The frame of the scene that shows the most kinds of element, the earliest of equals; or the first alarm. */
function pickFrame(scene: YardScene, pick: "most" | "alarm"): number {
  const frames = scene.all();
  if (pick === "alarm") {
    const alarm = frames.find((f) => f.alarm);
    if (alarm !== undefined) return alarm.seq;
  }
  let best = frames[0]?.seq ?? 0;
  let most = -1;
  for (const f of frames) {
    const n = elementsAt(scene, f.seq).size;
    if (n > most) {
      most = n;
      best = f.seq;
    }
  }
  return best;
}

/**
 * Draws bundled stories' payments with the yard's own renderer, as a
 * legend: it loads the moments, builds the scene of the one chosen for the
 * width given, draws it, and publishes the spots a view lays its controls
 * over and the spot the reader points at. Nothing here reads the DOM.
 */
export class YardLegend {
  readonly view = new Store<LegendView>({ kind: "loading" });
  private readonly engine: SimEngine;
  private moments: readonly Loaded[] = [];
  private shown: ReadonlySet<YardElement> = new Set();
  private current = 0;
  private selected: string | null = null;
  private scene: YardScene | null = null;
  private spots: readonly LegendSpot[] = [];
  private renderer: YardRenderer | null = null;
  private width = 0;
  private dpr = 1;

  constructor(engine: SimEngine) {
    this.engine = engine;
  }

  /** Replays the moments' stories from the engine; the bundled traces serve them while the simulator loads. */
  async load(signal?: AbortSignal): Promise<void> {
    const stories = this.engine.stories();
    const loaded: Loaded[] = [];
    try {
      for (const m of MOMENTS) {
        const story = stories.find((s) => s.id === m.story);
        if (story === undefined) continue;
        const model = modelOf(story, (await this.engine.replay(story, signal)).trace);
        const reference = new YardScene(model, REFERENCE_WIDTH);
        const seq = pickFrame(reference, m.pick);
        const elements = elementsAt(reference, seq);
        loaded.push({ info: { id: story.id, title: story.title }, model, seq, elements });
      }
    } catch (e) {
      if (signal?.aborted === true || (e instanceof EngineError && e.code === "aborted")) return;
      this.view.set({ kind: "error", message: e instanceof Error ? e.message : String(e) });
      return;
    }
    if (signal?.aborted === true) return;
    if (loaded.length === 0) {
      this.view.set({ kind: "error", message: "No bundled story to draw the yard from." });
      return;
    }
    this.moments = loaded;
    this.shown = new Set(loaded.flatMap((m) => [...m.elements]));
    this.current = 0;
    this.rebuild();
  }

  attach(renderer: YardRenderer): void {
    this.renderer = renderer;
    this.rebuild();
  }

  detach(): void {
    this.renderer = null;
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
    this.draw();
  }

  /** Shows moment `i`. */
  choose(i: number): void {
    if (i === this.current || this.moments[i] === undefined) return;
    this.current = i;
    this.selected = null;
    this.rebuild();
  }

  /** The spot the reader points at, focuses, or taps; null shows the introduction. */
  select(key: string | null): void {
    if (key === this.selected) return;
    this.selected = key;
    this.publish();
  }

  /** Shows the first moment that has the element and points at its first spot. */
  find(element: YardElement): void {
    const i = this.moments.findIndex((m) => m.elements.has(element));
    if (i < 0) return;
    this.choose(i);
    const v = this.view.get();
    const spot = v.kind === "ready" ? v.spots.find((s) => s.element === element) : undefined;
    this.select(spot?.key ?? null);
  }

  private rebuild(): void {
    const m = this.moments[this.current];
    this.scene = m === undefined || this.width <= 0 ? null : new YardScene(m.model, this.width);
    this.spots = this.scene === null || m === undefined ? [] : legendSpots(this.scene, m.seq);
    this.renderer?.resize(this.width, this.scene?.geometry.height ?? 0, this.dpr);
    this.renderer?.setScene(this.scene);
    this.draw();
    this.publish();
  }

  private draw(): void {
    const m = this.moments[this.current];
    if (m !== undefined && this.scene !== null) this.renderer?.render(this.scene.at(m.seq), null, 1);
  }

  private publish(): void {
    const m = this.moments[this.current];
    if (m === undefined) return;
    const spots = this.spots;
    this.view.set({
      kind: "ready",
      moments: this.moments.map((x) => x.info),
      moment: this.current,
      spots,
      height: this.scene?.geometry.height ?? 0,
      selected: spots.find((s) => s.key === this.selected) ?? null,
      shown: this.shown,
    });
  }
}
