import { EngineError, type ReplayRequest, type ReplayResult, type SimEngine } from "../sim/engine.ts";
import { TracePlaybackController, type FrameScheduler, type PlaybackFrame } from "../playback/controller.ts";
import { CheckpointIndex } from "../state/checkpoints.ts";
import type { ReplayState } from "../state/replay.ts";
import { TraceIndex, type PaymentSummary } from "../state/traceIndex.ts";
import { TimelineModel } from "../timeline/model.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import { TraceFormatError } from "../trace/format.ts";
import { explainViolation, type ViolationExplanation } from "../model/explain.ts";
import { Store } from "./store.ts";
import { EventKind } from "../../gen/constants.ts";

export interface LoadedRun {
  /** Increments on every load, so views can reset per run. */
  readonly id: number;
  readonly request: ReplayRequest;
  readonly decoder: BinaryTraceDecoder;
  readonly index: TraceIndex;
  readonly checkpoints: CheckpointIndex;
  readonly model: TimelineModel;
  readonly controller: TracePlaybackController;
  readonly payments: readonly PaymentSummary[];
}

export type RecorderStatus =
  | { readonly kind: "empty" }
  | { readonly kind: "loading"; readonly request: ReplayRequest }
  | { readonly kind: "error"; readonly request: ReplayRequest; readonly message: string }
  | { readonly kind: "ready"; readonly run: LoadedRun };

/** The parts of a playback frame that change at most once per event. */
export interface Cursor {
  readonly seq: number;
  readonly playing: boolean;
  readonly speed: number;
  readonly selectedTxn: bigint | null;
  readonly frozenOn: number | null;
}

export interface ShowOptions {
  readonly at?: number | null;
  readonly txn?: bigint | null;
  readonly autoplay?: boolean;
  /** Opens frozen on the first violation instead of at `at`. */
  readonly atFirstViolation?: boolean;
  /** Opens on the last event. */
  readonly atEnd?: boolean;
  /** Opens on the focus payment's first send of this message kind (a story's opening step), unless `at` is given. */
  readonly atFirstSend?: number;
}

export const DEFAULT_ZOOM = 18;

/**
 * Owns the run shown in the recorder: decoding, indexes, the playback
 * controller, inspector focus, and causal-chain highlighting.
 */
export class RecorderSession {
  readonly status = new Store<RecorderStatus>({ kind: "empty" });
  readonly cursor = new Store<Cursor>({ seq: 0, playing: false, speed: 1, selectedTxn: null, frozenOn: null });
  /**
   * The selection: the event picked in any view of the run (the train graph, the yard, the departure board, a step
   * list), shown in the inspector and marked in every view; null follows the playhead. A car or a message is
   * selected by its send event. Change it with select or setFocus.
   */
  readonly focus = new Store<number | null>(null);
  /** Whether the causal chain of the focused event is highlighted. */
  readonly chain = new Store<boolean>(false);
  readonly zoom = new Store<number>(DEFAULT_ZOOM);

  private readonly engine: SimEngine;
  private readonly scheduler: FrameScheduler;
  private runs = 0;
  private abort: AbortController | null = null;
  private unsubscribe: (() => void) | null = null;
  private cache: ReplayState | null = null;

  constructor(engine: SimEngine, scheduler: FrameScheduler) {
    this.engine = engine;
    this.scheduler = scheduler;
  }

  get run(): LoadedRun | null {
    const s = this.status.get();
    return s.kind === "ready" ? s.run : null;
  }

  async load(request: ReplayRequest, opts: ShowOptions = {}): Promise<void> {
    this.abort?.abort();
    const abort = new AbortController();
    this.abort = abort;
    this.status.set({ kind: "loading", request });
    try {
      const result = await this.engine.replay(request, abort.signal);
      if (abort.signal.aborted) return;
      this.show(result, opts);
    } catch (e) {
      if (abort.signal.aborted || (e instanceof EngineError && e.code === "aborted")) return;
      this.detach();
      this.status.set({ kind: "error", request, message: e instanceof Error ? e.message : String(e) });
    }
  }

  /** Shows a trace that was already produced (replay, hunt, sandbox). */
  show(result: ReplayResult, opts: ShowOptions = {}): void {
    let decoder: BinaryTraceDecoder;
    try {
      decoder = new BinaryTraceDecoder(result.trace);
    } catch (e) {
      const message = e instanceof TraceFormatError ? `The trace is not valid: ${e.message}` : String(e);
      this.detach();
      this.status.set({ kind: "error", request: result.request, message });
      return;
    }
    this.detach();
    const index = new TraceIndex(decoder);
    const firstViolation = index.violations[0];
    let seq = opts.at ?? 0;
    if (opts.atFirstViolation === true && firstViolation !== undefined) seq = firstViolation;
    else if (opts.atEnd === true) seq = decoder.length;
    else if (opts.atFirstSend !== undefined && opts.at == null) {
      const kind = opts.atFirstSend;
      seq = (result.focusTxn === null ? [] : index.eventsOf(result.focusTxn)).find((q) => decoder.kind(q) === EventKind.EvSend && decoder.msg(q) === kind) ?? 0;
    }
    const controller = new TracePlaybackController(index, this.scheduler, {
      seq,
      txn: opts.txn ?? result.focusTxn,
      speed: this.cursor.get().speed,
    });
    const run: LoadedRun = {
      id: ++this.runs,
      request: result.request,
      decoder,
      index,
      checkpoints: new CheckpointIndex(decoder),
      model: new TimelineModel(decoder),
      controller,
      payments: index.payments(),
    };
    this.cache = null;
    this.focus.set(null);
    this.chain.set(false);
    this.unsubscribe = controller.subscribe((f) => {
      this.onFrame(f);
    });
    this.onFrame(controller.frame);
    this.status.set({ kind: "ready", run });
    if (opts.autoplay === true && seq === 0) controller.play();
  }

  private detach(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.run?.controller.dispose();
  }

  private onFrame(f: PlaybackFrame): void {
    const c = this.cursor.get();
    if (c.seq === f.seq && c.playing === f.playing && c.speed === f.speed && c.selectedTxn === f.selectedTxn && c.frozenOn === f.frozenOn) {
      return;
    }
    if (c.seq !== f.seq && this.focus.get() !== null && f.playing) this.focus.set(null);
    if (f.frozenOn !== null && c.frozenOn !== f.frozenOn) {
      this.focus.set(f.frozenOn);
      this.chain.set(true);
    }
    if (f.playing && this.chain.get()) this.chain.set(false);
    this.cursor.set({ seq: f.seq, playing: f.playing, speed: f.speed, selectedTxn: f.selectedTxn, frozenOn: f.frozenOn });
  }

  /**
   * The replay state after event seq. Stepping forward applies events to a
   * cached state; any other move restores from the nearest checkpoint.
   */
  stateAt(seq: number): ReplayState {
    const run = this.run;
    if (run === null) throw new Error("no run loaded");
    const c = this.cache;
    if (c !== null && c.seq <= seq && seq - c.seq < run.checkpoints.interval) {
      for (let s = c.seq + 1; s <= seq; s++) c.apply(run.decoder, s);
      return c;
    }
    this.cache = run.checkpoints.stateAt(seq);
    return this.cache;
  }

  /** The event the inspector should show. */
  inspected(): number {
    return this.focus.get() ?? this.cursor.get().seq;
  }

  /**
   * Selects event `seq` from a view: the playhead moves to it, and the inspector and every view mark it. A view that
   * lets the reader pick something (an arrow, a car, a row) calls this, so a pick in one is a pick in all.
   */
  select(seq: number): void {
    const run = this.run;
    if (run === null) return;
    run.controller.seek(seq);
    this.setFocus(seq);
  }

  setFocus(seq: number | null): void {
    this.focus.set(seq);
    if (seq === null) this.chain.set(false);
  }

  showChain(on: boolean): void {
    this.chain.set(on);
  }

  /** Moves the playhead to the causal parent of the inspected event. */
  stepToCause(): void {
    const run = this.run;
    if (run === null) return;
    const cause = run.decoder.length > 0 ? run.decoder.causeSeq(Math.max(1, this.inspected())) : 0;
    if (cause < 1) return;
    run.controller.seek(cause);
    this.focus.set(cause);
    this.chain.set(true);
  }

  /** Restarts playback of the current run from the beginning. */
  replay(): void {
    const run = this.run;
    if (run === null) return;
    this.focus.set(null);
    this.chain.set(false);
    run.controller.seek(0);
    run.controller.play();
  }

  /** Explanation for the violation playback is frozen on, if any. */
  explanation(): { seq: number; text: ViolationExplanation } | null {
    const run = this.run;
    const frozen = this.cursor.get().frozenOn;
    if (run === null || frozen === null) return null;
    const state = run.checkpoints.stateAt(frozen);
    const v = state.violations.find((x) => x.seq === frozen);
    if (v === undefined) return null;
    return { seq: frozen, text: explainViolation(v, state, run.index) };
  }

  dispose(): void {
    this.abort?.abort();
    this.detach();
  }
}
