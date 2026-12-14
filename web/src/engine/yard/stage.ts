import type { PaymentModels } from "../payment/models.ts";
import type { PlaybackController, PlaybackFrame } from "../playback/controller.ts";
import { Store } from "../session/store.ts";
import type { YardPalette, YardRenderer } from "./renderer.ts";
import { YardScene } from "./scene.ts";

/** What the yard's view shows around the canvas: the payment drawn, and the text alternative of the frame drawn. */
export interface YardView {
  /** The selected payment, or null when none is selected. */
  readonly txn: bigint | null;
  /** What is on every section, at every station, and on the panel. */
  readonly description: readonly string[];
}

const NONE: readonly string[] = [];

/**
 * Drives the yard from the playback controller, the one frame loop of the
 * recorder: it builds the selected payment's scene when the payment or the
 * width changes, and draws on every frame whose event differs from the one
 * drawn. Views subscribe to `view`; nothing here reads the DOM.
 */
export class YardStage {
  readonly view = new Store<YardView>({ txn: null, description: NONE });
  private readonly controller: PlaybackController;
  private readonly models: PaymentModels;
  private renderer: YardRenderer | null = null;
  private unsubscribe: (() => void) | null = null;
  private scene: YardScene | null = null;
  private width = 0;
  private dpr = 1;
  private txn: bigint | null = null;
  private drawn = -1;

  constructor(controller: PlaybackController, models: PaymentModels) {
    this.controller = controller;
    this.models = models;
  }

  attach(renderer: YardRenderer): void {
    this.detach();
    this.renderer = renderer;
    this.unsubscribe = this.controller.subscribe(this.onFrame);
    this.rebuild();
  }

  detach(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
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
    this.draw(this.controller.frame.seq, true);
  }

  private readonly onFrame = (f: PlaybackFrame): void => {
    if (f.selectedTxn !== this.txn) this.rebuild();
    else this.draw(f.seq, false);
  };

  private rebuild(): void {
    const f = this.controller.frame;
    this.txn = f.selectedTxn;
    const model = this.models.of(this.txn);
    this.scene = model === null || this.width <= 0 ? null : new YardScene(model, this.width);
    this.renderer?.resize(this.width, this.scene?.geometry.height ?? 0, this.dpr);
    this.renderer?.setScene(this.scene);
    this.draw(f.seq, true);
  }

  private draw(seq: number, force: boolean): void {
    const scene = this.scene;
    const frame = scene?.at(seq) ?? null;
    const at = frame?.seq ?? -1;
    if (!force && at === this.drawn) return;
    this.drawn = at;
    this.renderer?.render(seq);
    const description = frame?.description ?? NONE;
    const v = this.view.get();
    if (v.txn !== this.txn || v.description !== description) this.view.set({ txn: this.txn, description });
  }
}
