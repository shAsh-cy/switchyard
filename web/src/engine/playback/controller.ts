import { upperBound, type TraceIndex } from "../state/traceIndex.ts";

export interface FrameScheduler {
  request(cb: (nowMs: number) => void): number;
  cancel(handle: number): void;
}

export const animationFrameScheduler: FrameScheduler = {
  request: (cb) => requestAnimationFrame(cb),
  cancel: (h) => {
    cancelAnimationFrame(h);
  },
};

/**
 * The playhead. The controller keeps one frame and updates it in place, so a
 * frame of its loop allocates nothing: a listener reads it when called and
 * copies what it keeps.
 */
export interface PlaybackFrame {
  /** Last applied event; 0 means before the first event. */
  readonly seq: number;
  /** Fractional playhead, seq <= position < seq + 1, for in-flight motion. */
  readonly position: number;
  readonly length: number;
  readonly playing: boolean;
  readonly speed: number;
  readonly selectedTxn: bigint | null;
  /**
   * The violation the run stopped on, while the playhead is on it or after it: the last violation at or before the
   * playhead while paused, so its verdict stays up at any later event; null while playing.
   */
  readonly frozenOn: number | null;
}

/**
 * Where payment playback stops and how long it stays at each stop at speed
 * 1: a payment's story steps (PaymentModel.pace), so a story plays in a
 * bounded time with every step's caption on screen.
 */
export interface Pace {
  /** Events to stop on, in order. */
  readonly seqs: readonly number[];
  /** Milliseconds at each stop before moving on, at speed 1. */
  readonly dwellMs: readonly number[];
}

/** Gives the pace of a payment, or null to step through every event of it at PAYMENT_RATE. */
export interface PaceSource {
  paceOf(txn: bigint): Pace | null;
}

/** Called on every frame of the controller's loop with the frame's time; returns whether it needs another frame. */
export type Animator = (nowMs: number) => boolean;

export interface PlaybackController {
  readonly frame: PlaybackFrame;
  subscribe(listener: (f: PlaybackFrame) => void): () => void;
  /**
   * Runs `step` from the controller's frame loop, the one loop of the
   * recorder, for as long as it returns true; `wake` restarts the loop.
   */
  animate(step: Animator): () => void;
  wake(): void;
  /** How long the playhead stays on its current event at the current speed while playing; 0 when paused. */
  dwellMs(): number;
  play(): void;
  pause(): void;
  toggle(): void;
  step(delta: number): void;
  seek(seq: number): void;
  /**
   * Goes to the end of the run as the checker saw it: the first violation, where the run stopped and the
   * freeze-frame stands, or else the last event.
   */
  seekEnd(): void;
  setSpeed(speed: number): void;
  selectTxn(txn: bigint | null): void;
  /** Moves to the next or previous event of the selected payment. */
  stepPayment(dir: 1 | -1): void;
  /**
   * With a payment selected, play steps through that payment's stops only
   * (its pace, or its events at PAYMENT_RATE without one) and stops after
   * the last. Off, play walks every event at BASE_RATE.
   */
  setPaymentPlayback(on: boolean): void;
  /** Where payment playback finds each payment's pace. */
  setPace(source: PaceSource | null): void;
  dispose(): void;
}

export const SPEEDS = [0.25, 0.5, 1, 2, 4, 8, 16, 64] as const;
/** Events per second at speed 1. */
export const BASE_RATE = 6;
/** Events of the selected payment per second at speed 1 when it has no pace. */
export const PAYMENT_RATE = 1.25;
/** The longest tick: after a long pause (a background tab) a frame moves the playhead this much at most. */
const MAX_TICK_MS = 250;

/**
 * Drives a playhead over a trace. Playback advances in events, not virtual
 * time, so long idle stretches (deadlines) do not stall it. Playing stops on
 * the first violation it reaches. Its frame loop is the recorder's only one:
 * views that animate run from it (animate).
 */
export class TracePlaybackController implements PlaybackController {
  private readonly state: { -readonly [K in keyof PlaybackFrame]: PlaybackFrame[K] };
  private readonly index: TraceIndex;
  private readonly scheduler: FrameScheduler;
  private readonly listeners = new Set<(f: PlaybackFrame) => void>();
  private readonly animators: Animator[] = [];
  private handle: number | null = null;
  private lastTick: number | null = null;
  private paymentPlayback = false;
  private pace: PaceSource | null = null;
  /** The pace of a payment without one, its events at PAYMENT_RATE, kept for the last payment asked. */
  private uniform: { readonly txn: bigint; readonly pace: Pace } | null = null;

  constructor(index: TraceIndex, scheduler: FrameScheduler, initial?: { seq?: number; txn?: bigint | null; speed?: number }) {
    this.index = index;
    this.scheduler = scheduler;
    const length = index.decoder.length;
    const seq = clamp(initial?.seq ?? 0, 0, length);
    this.state = {
      seq,
      position: seq,
      length,
      playing: false,
      speed: initial?.speed ?? 1,
      selectedTxn: initial?.txn ?? null,
      frozenOn: this.violationAt(seq),
    };
  }

  get frame(): PlaybackFrame {
    return this.state;
  }

  subscribe(listener: (f: PlaybackFrame) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  animate(step: Animator): () => void {
    this.animators.push(step);
    return () => {
      const i = this.animators.indexOf(step);
      if (i >= 0) this.animators.splice(i, 1);
    };
  }

  wake(): void {
    this.handle ??= this.scheduler.request(this.tick);
  }

  private emit(): void {
    for (const l of this.listeners) l(this.state);
  }

  /** Puts the playhead on `seq` at `position` and tells the listeners. */
  private place(seq: number, position: number): void {
    this.state.seq = seq;
    this.state.position = position;
    this.emit();
  }

  /** The last violation at or before event `seq`, or null before the first. */
  private violationAt(seq: number): number | null {
    const v = this.index.violations;
    return v[upperBound(v, seq) - 1] ?? null;
  }

  /** Pauses on event `seq`, frozen when it is a violation or follows one. */
  private stopAt(seq: number): void {
    const s = clamp(Math.round(seq), 0, this.state.length);
    this.state.playing = false;
    this.state.frozenOn = this.violationAt(s);
    this.place(s, s);
  }

  setPaymentPlayback(on: boolean): void {
    this.paymentPlayback = on;
  }

  setPace(source: PaceSource | null): void {
    this.pace = source;
  }

  /** The selected payment's pace when playback steps through it, else null. */
  private stops(): Pace | null {
    const txn = this.state.selectedTxn;
    if (!this.paymentPlayback || txn === null) return null;
    const paced = this.pace?.paceOf(txn) ?? null;
    if (paced !== null && paced.seqs.length > 0) return paced;
    if (this.uniform?.txn !== txn) {
      const seqs = this.index.eventsOf(txn);
      this.uniform = { txn, pace: { seqs, dwellMs: seqs.map(() => 1000 / PAYMENT_RATE) } };
    }
    return this.uniform.pace.seqs.length > 0 ? this.uniform.pace : null;
  }

  /**
   * The playhead after `ms` of playing from `position` towards the next
   * stop, interpolating between them. It reaches at most one stop a frame, so
   * every story step is drawn and captioned even when a frame comes late.
   */
  private advanceThrough(pace: Pace, position: number, ms: number): number {
    const seqs = pace.seqs;
    const i = upperBound(seqs, position) - 1;
    const a = seqs[i] ?? 0;
    const b = seqs[i + 1];
    if (b === undefined) return Math.max(position, a);
    const dwell = pace.dwellMs[i] ?? 0;
    const f = (position - a) / (b - a);
    const left = (1 - f) * dwell;
    return ms < left ? a + (b - a) * (f + ms / dwell) : b;
  }

  dwellMs(): number {
    if (!this.state.playing) return 0;
    const pace = this.stops();
    if (pace === null) return 1000 / (BASE_RATE * this.state.speed);
    const i = upperBound(pace.seqs, this.state.position) - 1;
    return (pace.dwellMs[i] ?? 0) / this.state.speed;
  }

  play(): void {
    if (this.state.playing) return;
    const stops = this.stops()?.seqs ?? null;
    const last = stops?.at(-1) ?? this.state.length;
    const from = this.state.seq >= Math.min(last, this.state.length) ? 0 : this.state.seq;
    // Stepping through a payment starts on its first stop, not after a
    // stop's wait on the events before it.
    const first = stops?.[0];
    const start = first !== undefined && from < first ? first : from;
    this.lastTick = null;
    this.state.playing = true;
    this.state.frozenOn = null;
    if (start !== this.state.seq) this.place(start, start);
    else this.emit();
    this.wake();
  }

  pause(): void {
    if (!this.state.playing) return;
    this.cancel();
    this.stopAt(this.state.seq);
    this.keepAnimating();
  }

  toggle(): void {
    if (this.state.playing) this.pause();
    else this.play();
  }

  /** After a move that stopped the loop, lets an animation it started or left halfway run on. */
  private keepAnimating(): void {
    if (this.animators.length > 0) this.wake();
  }

  private cancel(): void {
    if (this.handle !== null) {
      this.scheduler.cancel(this.handle);
      this.handle = null;
    }
  }

  /**
   * The one frame loop: advances the playhead while playing, then runs the
   * animators, and asks for another frame while either needs one.
   */
  private readonly tick = (now: number): void => {
    this.handle = null;
    if (this.state.playing) this.advance(now);
    let busy = false;
    for (const a of this.animators) if (a(now)) busy = true;
    if (this.state.playing || busy) this.wake();
  };

  private advance(now: number): void {
    const dt = this.lastTick === null ? 0 : Math.min(now - this.lastTick, MAX_TICK_MS);
    this.lastTick = now;
    const pace = this.stops();
    const stops = pace?.seqs ?? null;
    const end = stops === null ? this.state.length : Math.min(this.state.length, stops.at(-1) ?? this.state.length);
    // A payment selected after playback started (autoplay begins while the
    // story loads) is entered on its first stop, as play() does, instead of
    // crawling through the events before it.
    const first = stops?.[0];
    if (first !== undefined && this.state.position < first) {
      this.place(first, first);
      return;
    }
    const position =
      pace === null
        ? Math.min(this.state.position + (dt / 1000) * BASE_RATE * this.state.speed, this.state.length)
        : this.advanceThrough(pace, this.state.position, dt * this.state.speed);
    // Stepping through a payment, the current event is the payment's last
    // stop reached, not whichever other event lies under the position, so
    // the page updates once per stop.
    const seq = stops === null ? Math.floor(position) : Math.max(this.state.seq, stops[upperBound(stops, position) - 1] ?? 0);
    const violation = this.index.violationIn(this.state.seq, seq);
    if (violation !== null) {
      this.state.playing = false;
      this.state.frozenOn = violation;
      this.place(violation, violation);
      return;
    }
    if (seq >= end) {
      this.state.playing = false;
      this.place(end, end);
      return;
    }
    this.place(seq, position);
  }

  step(delta: number): void {
    this.cancel();
    this.stopAt(this.state.seq + delta);
    this.keepAnimating();
  }

  seek(seq: number): void {
    this.cancel();
    this.stopAt(seq);
    this.keepAnimating();
  }

  seekEnd(): void {
    this.seek(this.index.violations[0] ?? this.state.length);
  }

  setSpeed(speed: number): void {
    if (!(speed > 0)) return;
    this.state.speed = speed;
    this.emit();
  }

  selectTxn(txn: bigint | null): void {
    this.state.selectedTxn = txn;
    this.emit();
  }

  stepPayment(dir: 1 | -1): void {
    const txn = this.state.selectedTxn;
    if (txn === null) {
      this.step(dir);
      return;
    }
    const next = this.index.neighbour(txn, this.state.seq, dir);
    if (next !== null) this.seek(next);
  }

  dispose(): void {
    this.cancel();
    this.listeners.clear();
    this.animators.length = 0;
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}
