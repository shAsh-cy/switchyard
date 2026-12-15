import { EngineError, type ReplayRequest, type ReplayResult, type SimEngine } from "../sim/engine.ts";
import { TracePlaybackController, type FrameScheduler, type PlaybackFrame } from "../playback/controller.ts";
import { CheckpointIndex } from "../state/checkpoints.ts";
import { inspect, type Inspection } from "../state/inspection.ts";
import type { ReplayState } from "../state/replay.ts";
import { TraceIndex, type PaymentSummary } from "../state/traceIndex.ts";
import { TimelineModel, type Lane } from "../timeline/model.ts";
import type { SeqRange } from "../timeline/viewport.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import { TraceFormatError } from "../trace/format.ts";
import { explainViolation, type ViolationExplanation } from "../model/explain.ts";
import { freezeSteps, type FreezeStep } from "../narration/steps.ts";
import { stepAt } from "../narration/position.ts";
import { DepartureBoards } from "../payment/board.ts";
import { PaymentModels } from "../payment/models.ts";
import { YardStage } from "../yard/stage.ts";
import { Store } from "./store.ts";
import { EventKind, InvariantID } from "../../gen/constants.ts";
import { invariantName } from "../model/describe.ts";
import { nodeName } from "../model/ids.ts";

/**
 * A run on screen: the trace, its indexes, the playback controller, and the
 * engines every view of it reads, composed once when the run is shown.
 */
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
  /** The payment models every view of a payment reads; story playback walks the selected one at its pace. */
  readonly models: PaymentModels;
  /** The yard, drawing the selected payment from the controller's frame loop. */
  readonly yard: YardStage;
  /** The departure boards, the text alternative of the yard and the train graph. */
  readonly boards: DepartureBoards;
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

/** The freeze-frame: the violation playback stopped on, explained, with its numbered steps. It stays up until play resumes. */
export interface Frozen {
  readonly seq: number;
  readonly text: ViolationExplanation;
  /** The payment the violation broke. */
  readonly txn: bigint;
  readonly steps: readonly FreezeStep[];
  /** Each step's number by its event, as the train graph numbers them. */
  readonly numbers: ReadonlyMap<number, number>;
  /** The steps' events, first to last, which the train graph fits. */
  readonly range: SeqRange | null;
  /** The ledger and the checker at the violation. */
  readonly ledger: Inspection;
  /** Which checker caught it, where and when: "Detected by the I3 atomicity checker at bank2, event 272." */
  readonly detected: string;
  /**
   * What the violation did to the run's money, when it is not conserved there: the consequence of the violation
   * where another invariant caught it, the violation itself where conservation (I7) did. Null while money balances.
   */
  readonly consequence: string | null;
}

export interface ShowOptions {
  readonly at?: number | null;
  readonly txn?: bigint | null;
  readonly autoplay?: boolean;
  /** Opens frozen on the first violation instead of at `at`. */
  readonly atFirstViolation?: boolean;
  /** Opens at the end of the run as the checker saw it: its first violation, where the run stops, else its last event. */
  readonly atEnd?: boolean;
  /** Opens on the first story step of the payment followed, unless `at` is given: a later visit opens paused there. */
  readonly atStoryStart?: boolean;
  /** Opens on the focus payment's first send of this message kind (a story's opening step), unless `at` is given. */
  readonly atFirstSend?: number;
  /**
   * Opens on the delivery of this car, found in the new run by its payment, send, and message (deliveryIn): the
   * counterpart, in the same run without a bug, of the moment the bug's run broke an invariant.
   */
  readonly atDeliveryOf?: CarMark | null;
}

/**
 * A car as another run of the same seed can find it: its payment, the event that sent it, its message and id, and
 * whether it was the duplicate copy. Two runs of one seed are the same event for event until a bug changes one, so a
 * car sent before that has the same send in both.
 */
export interface CarMark {
  readonly txn: bigint;
  readonly send: number;
  readonly msg: number;
  readonly msgId: bigint;
  readonly duplicate: boolean;
}

export const DEFAULT_ZOOM = 18;
/** How many inspections the session keeps: the inspector's, the freeze-frame's, and a step either way. */
const INSPECTIONS = 4;
const NO_LANES: readonly Lane[] = [];
/** What a run just shown compares its first frame with: nothing, so every part of that frame is new. */
const UNSEEN: Cursor = { seq: -1, playing: false, speed: 0, selectedTxn: null, frozenOn: null };

/**
 * Owns the run shown in the recorder: decoding, indexes, the playback
 * controller and the engines composed on it, inspector focus, causal-chain
 * highlighting, the freeze-frame, and what is said to assistive technology.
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
  /** Whether every payment's traffic is drawn, not only the selected one's; off on every new run. */
  readonly allTraffic = new Store<boolean>(false);
  /** The train graph's lanes: the selected payment's, with a lane for every other bank under all traffic. */
  readonly lanes = new Store<readonly Lane[]>(NO_LANES);
  readonly frozen = new Store<Frozen | null>(null);

  private readonly engine: SimEngine;
  private readonly scheduler: FrameScheduler;
  /** The page's polite live region: a step reached while paused, and a violation playback stopped on. */
  private readonly announcer: Store<string>;
  private runs = 0;
  private abort: AbortController | null = null;
  private unsubscribe: (() => void) | null = null;
  private cache: ReplayState | null = null;
  private shown: LoadedRun | null = null;
  private inspections: Inspection[] = [];
  private inspectedTxn: bigint | null = null;
  /** The frame the session last took in, or null for a run just shown, whose first frame is new whatever the cursor says. */
  private seen: Cursor | null = null;

  constructor(engine: SimEngine, scheduler: FrameScheduler, announcer = new Store<string>("")) {
    this.engine = engine;
    this.scheduler = scheduler;
    this.announcer = announcer;
  }

  get run(): LoadedRun | null {
    const s = this.status.get();
    return s.kind === "ready" ? s.run : null;
  }

  /** The run the status names: loading, failed, or shown; null before the first. */
  get request(): ReplayRequest | null {
    const s = this.status.get();
    if (s.kind === "empty") return null;
    return s.kind === "ready" ? s.run.request : s.request;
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
    const checkpoints = new CheckpointIndex(decoder);
    const model = new TimelineModel(decoder);
    const models = new PaymentModels({ decoder, index, model, checkpoints });
    const mark = opts.atDeliveryOf ?? null;
    const txn = opts.txn ?? result.focusTxn;
    const start = opts.atStoryStart === true && opts.at == null ? (models.of(txn)?.steps[0] ?? null) : null;
    const seq = (mark === null ? null : deliveryIn(models, mark)) ?? start ?? openingSeq(decoder, index, result.focusTxn, opts);
    const controller = new TracePlaybackController(index, this.scheduler, {
      seq,
      txn,
      speed: this.cursor.get().speed,
    });
    // Story playback walks the selected payment at its model's pace, and steps through it alone until all traffic is on.
    controller.setPace(models);
    controller.setPaymentPlayback(true);
    const run: LoadedRun = {
      id: ++this.runs,
      request: result.request,
      decoder,
      index,
      checkpoints,
      model,
      controller,
      payments: index.payments(),
      models,
      yard: new YardStage(controller, models, { focus: this.focus, select: (s) => { this.select(s); }, decoder }),
      boards: new DepartureBoards(models),
    };
    this.shown = run;
    this.cache = null;
    this.inspections = [];
    this.focus.set(null);
    this.chain.set(false);
    this.allTraffic.set(false);
    this.frozen.set(null);
    this.lanes.set(model.lanesFor(controller.frame.selectedTxn));
    this.seen = null;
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
    this.shown?.controller.dispose();
    this.shown = null;
  }

  private onFrame(f: PlaybackFrame): void {
    const c = this.seen ?? UNSEEN;
    if (c.seq === f.seq && c.playing === f.playing && c.speed === f.speed && c.selectedTxn === f.selectedTxn && c.frozenOn === f.frozenOn) {
      return;
    }
    if (c.seq !== f.seq && this.focus.get() !== null && f.playing) this.focus.set(null);
    if (f.frozenOn !== null && c.frozenOn !== f.frozenOn) {
      this.focus.set(f.frozenOn);
      this.chain.set(true);
    }
    if (f.playing && this.chain.get()) this.chain.set(false);
    if (c.selectedTxn !== f.selectedTxn) this.placeLanes(f.selectedTxn);
    const next: Cursor = { seq: f.seq, playing: f.playing, speed: f.speed, selectedTxn: f.selectedTxn, frozenOn: f.frozenOn };
    this.seen = next;
    this.cursor.set(next);
    if (f.playing) this.frozen.set(null);
    else if (f.frozenOn !== null && c.frozenOn !== f.frozenOn) this.freeze(f.frozenOn);
    else if (c.playing || c.seq !== f.seq) this.announceStep(next);
  }

  /** Puts the freeze-frame up on the violation at `seq`, and says so. */
  private freeze(seq: number): void {
    const run = this.shown;
    const text = this.explain(seq);
    if (run === null || text === null) return;
    const txn = run.decoder.txn(seq);
    const steps = freezeSteps(run.decoder, run.models.of(txn)?.captions ?? [], run.index.causalChain(seq), text.cites);
    const seqs = steps.map((s) => s.seq);
    const ledger = this.inspection(seq, txn);
    const invariant = run.decoder.result(seq);
    this.frozen.set({
      seq,
      text,
      txn,
      steps,
      numbers: new Map(steps.map((s) => [s.seq, s.n])),
      range: seqs.length === 0 ? null : { from: Math.min(...seqs), to: Math.max(...seqs) },
      ledger,
      detected: `Detected by the ${invariantName(invariant)} checker at ${nodeName(run.decoder.node(seq))}, event ${String(seq)}.`,
      consequence: consequenceOf(invariant, ledger.imbalance),
    });
    this.announcer.set(`Violation at event ${String(seq)}. ${text.headline}`);
  }

  /** Says the story step at a paused playhead, so a step or a pause is heard but playback does not talk over itself. */
  private announceStep(c: Cursor): void {
    const payment = this.shown?.models.of(c.selectedTxn) ?? null;
    if (payment === null) return;
    const caption = payment.captions[stepAt(payment.steps, c.seq).index];
    if (caption !== undefined) this.announcer.set(caption.text);
  }

  private placeLanes(txn: bigint | null): void {
    const model = this.shown?.model;
    if (model === undefined) return;
    this.lanes.set(this.allTraffic.get() ? model.lanesWithOthers(txn) : model.lanesFor(txn));
  }

  /** Draws every payment's traffic, or only the selected one's; with only one, playback steps through it alone. */
  setAllTraffic(on: boolean): void {
    this.allTraffic.set(on);
    this.shown?.controller.setPaymentPlayback(!on);
    this.placeLanes(this.cursor.get().selectedTxn);
  }

  /**
   * The replay state after event seq. Stepping forward applies events to a
   * cached state; any other move restores from the nearest checkpoint.
   */
  stateAt(seq: number): ReplayState {
    const run = this.shown;
    if (run === null) throw new Error("no run loaded");
    const c = this.cache;
    if (c !== null && c.seq <= seq && seq - c.seq < run.checkpoints.interval) {
      for (let s = c.seq + 1; s <= seq; s++) c.apply(run.decoder, s);
      return c;
    }
    this.cache = run.checkpoints.stateAt(seq);
    return this.cache;
  }

  /**
   * The ledger and the checker after event `seq`, the weighbridge scaled by payment `txn`: read once per event and
   * payment, and kept for the last few asked, so the inspector and the freeze-frame do not read them again.
   */
  inspection(seq: number, txn: bigint | null): Inspection {
    if (txn !== this.inspectedTxn) {
      this.inspections = [];
      this.inspectedTxn = txn;
    }
    const kept = this.inspections.find((i) => i.seq === seq);
    if (kept !== undefined) return kept;
    const run = this.shown;
    if (run === null) throw new Error("no run loaded");
    const made = inspect(this.stateAt(seq), run.decoder, txn);
    this.inspections = [made, ...this.inspections.slice(0, INSPECTIONS - 1)];
    return made;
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
    const run = this.shown;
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
    const run = this.shown;
    if (run === null) return;
    const cause = run.decoder.length > 0 ? run.decoder.causeSeq(Math.max(1, this.inspected())) : 0;
    if (cause < 1) return;
    run.controller.seek(cause);
    this.focus.set(cause);
    this.chain.set(true);
  }

  /** Restarts playback of the current run from the beginning. */
  replay(): void {
    const run = this.shown;
    if (run === null) return;
    this.focus.set(null);
    this.chain.set(false);
    run.controller.seek(0);
    run.controller.play();
  }

  /** The car whose delivery broke the shown run's first invariant, marked so the same run without the bug finds it. */
  violatingCar(): CarMark | null {
    const run = this.shown;
    const v = run?.index.violations[0];
    if (run === null || v === undefined) return null;
    const txn = run.decoder.txn(v);
    const car = run.models.of(txn)?.frameAt(v).violation?.car ?? null;
    return car === null ? null : { txn, send: car.send, msg: car.msg, msgId: car.msgId, duplicate: car.duplicate };
  }

  /** Explanation for the violation playback is frozen on, if any. */
  explanation(): { seq: number; text: ViolationExplanation } | null {
    const frozen = this.cursor.get().frozenOn;
    const text = frozen === null ? null : this.explain(frozen);
    return frozen === null || text === null ? null : { seq: frozen, text };
  }

  private explain(seq: number): ViolationExplanation | null {
    const run = this.shown;
    if (run === null) return null;
    const state = run.checkpoints.stateAt(seq);
    const v = state.violations.find((x) => x.seq === seq);
    return v === undefined ? null : explainViolation(v, state, run.index);
  }

  dispose(): void {
    this.abort?.abort();
    this.detach();
  }
}

/** The freeze-frame's line on the run's money: a consequence of the violation unless conservation (I7) caught it. */
export function consequenceOf(invariant: number, imbalance: string | null): string | null {
  if (imbalance === null) return null;
  return invariant === InvariantID.InvI7 ? `${imbalance}.` : `Its consequence across the whole run: ${imbalance}.`;
}

/**
 * The delivery of a marked car in a run: the car of the marked payment with the same send and message (the copy that
 * is or is not the duplicate, as marked), else the first delivered copy of the same message. Null when the run has
 * no such delivery.
 */
export function deliveryIn(models: PaymentModels, mark: CarMark): number | null {
  const same = (models.of(mark.txn)?.cars ?? []).filter((c) => c.msg === mark.msg && c.msgId === mark.msgId && !c.lost && c.endNs !== null);
  const car = same.find((c) => c.send === mark.send && c.duplicate === mark.duplicate) ?? same.find((c) => c.send === mark.send) ?? same[0];
  return car?.end ?? null;
}

/** Where a run opens: at the link's playhead, its first violation, its end (the first violation if any), or its story's opening step. */
function openingSeq(d: BinaryTraceDecoder, index: TraceIndex, focusTxn: bigint | null, opts: ShowOptions): number {
  const firstViolation = index.violations[0];
  if (opts.atFirstViolation === true && firstViolation !== undefined) return firstViolation;
  if (opts.atEnd === true) return firstViolation ?? d.length;
  if (opts.atFirstSend !== undefined && opts.at == null) {
    const kind = opts.atFirstSend;
    return (focusTxn === null ? [] : index.eventsOf(focusTxn)).find((q) => d.kind(q) === EventKind.EvSend && d.msg(q) === kind) ?? 0;
  }
  return opts.at ?? 0;
}
