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

export interface PlaybackFrame {
  /** Last applied event; 0 means before the first event. */
  readonly seq: number;
  /** Fractional playhead, seq <= position < seq + 1, for in-flight motion. */
  readonly position: number;
  readonly length: number;
  readonly playing: boolean;
  readonly speed: number;
  readonly selectedTxn: bigint | null;
  /** The violation playback stopped on, while the playhead stays on it. */
  readonly frozenOn: number | null;
}

export interface PlaybackController {
  readonly frame: PlaybackFrame;
  subscribe(listener: (f: PlaybackFrame) => void): () => void;
  play(): void;
  pause(): void;
  toggle(): void;
  step(delta: number): void;
  seek(seq: number): void;
  setSpeed(speed: number): void;
  selectTxn(txn: bigint | null): void;
  /** Moves to the next or previous event of the selected payment. */
  stepPayment(dir: 1 | -1): void;
  /**
   * With a payment selected, play steps through that payment's events only,
   * at PAYMENT_RATE, and stops after its last event. Off, play walks every
   * event at BASE_RATE.
   */
  setPaymentPlayback(on: boolean): void;
  dispose(): void;
}

export const SPEEDS = [0.25, 0.5, 1, 2, 4, 8, 16, 64] as const;
/** Events per second at speed 1. */
export const BASE_RATE = 6;
/** Events of the selected payment per second at speed 1, slow enough to read each caption. */
export const PAYMENT_RATE = 1.25;

/**
 * Drives a playhead over a trace. Playback advances in events, not virtual
 * time, so long idle stretches (deadlines) do not stall it. Playing stops on
 * the first violation it reaches.
 */
export class TracePlaybackController implements PlaybackController {
  private state: PlaybackFrame;
  private readonly index: TraceIndex;
  private readonly scheduler: FrameScheduler;
  private readonly listeners = new Set<(f: PlaybackFrame) => void>();
  private handle: number | null = null;
  private lastTick: number | null = null;
  private paymentPlayback = false;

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

  private emit(next: Partial<PlaybackFrame>): void {
    this.state = { ...this.state, ...next };
    for (const l of this.listeners) l(this.state);
  }

  private violationAt(seq: number): number | null {
    return this.index.violations.includes(seq) ? seq : null;
  }

  private moveTo(seq: number, extra: Partial<PlaybackFrame> = {}): void {
    const s = clamp(Math.round(seq), 0, this.state.length);
    this.emit({ seq: s, position: s, frozenOn: this.violationAt(s), ...extra });
  }

  setPaymentPlayback(on: boolean): void {
    this.paymentPlayback = on;
  }

  /** The selected payment's events when playback steps through them, else null. */
  private steps(): readonly number[] | null {
    const txn = this.state.selectedTxn;
    if (!this.paymentPlayback || txn === null) return null;
    const list = this.index.eventsOf(txn);
    return list.length > 0 ? list : null;
  }

  /** The playhead after advancing `by` payment events from `position`, interpolating between them. */
  private advanceThrough(steps: readonly number[], position: number, by: number): number {
    let i = upperBound(steps, position);
    let a = steps[i - 1] ?? 0;
    let b = steps[i];
    if (b === undefined) return position;
    let f = (position - a) / (b - a) + by;
    while (f >= 1) {
      i++;
      a = b;
      b = steps[i];
      f -= 1;
      if (b === undefined) return a;
    }
    return a + (b - a) * f;
  }

  play(): void {
    if (this.state.playing) return;
    const last = this.steps()?.at(-1) ?? this.state.length;
    const from = this.state.seq >= Math.min(last, this.state.length) ? 0 : this.state.seq;
    // Stepping through a payment starts on its first event, not after a
    // step's wait on the events before it.
    const first = this.steps()?.[0];
    const start = first !== undefined && from < first ? first : from;
    const restart = start !== this.state.seq ? { seq: start, position: start } : {};
    this.emit({ ...restart, playing: true, frozenOn: null });
    this.lastTick = null;
    this.handle = this.scheduler.request(this.tick);
  }

  pause(): void {
    if (!this.state.playing) return;
    this.cancel();
    this.moveTo(this.state.seq, { playing: false });
  }

  toggle(): void {
    if (this.state.playing) this.pause();
    else this.play();
  }

  private cancel(): void {
    if (this.handle !== null) {
      this.scheduler.cancel(this.handle);
      this.handle = null;
    }
  }

  private readonly tick = (now: number): void => {
    this.handle = null;
    if (!this.state.playing) return;
    const dt = this.lastTick === null ? 0 : Math.min(now - this.lastTick, 250);
    this.lastTick = now;
    const steps = this.steps();
    const end = steps === null ? this.state.length : Math.min(this.state.length, steps.at(-1) ?? this.state.length);
    // A payment selected after playback started (autoplay begins while the
    // story loads) is entered on its first event, as play() does, instead of
    // crawling through the events before it at the payment's step rate.
    const first = steps?.[0];
    if (first !== undefined && this.state.position < first) {
      this.emit({ seq: first, position: first });
      this.handle = this.scheduler.request(this.tick);
      return;
    }
    const position =
      steps === null
        ? Math.min(this.state.position + (dt / 1000) * BASE_RATE * this.state.speed, this.state.length)
        : this.advanceThrough(steps, this.state.position, (dt / 1000) * PAYMENT_RATE * this.state.speed);
    // Stepping through a payment, the current event is the payment's last
    // event reached, not whichever other event lies under the position, so
    // the page updates once per event of the payment.
    const seq = steps === null ? Math.floor(position) : Math.max(this.state.seq, steps[upperBound(steps, position) - 1] ?? 0);
    const violation = this.index.violationIn(this.state.seq, seq);
    if (violation !== null) {
      this.emit({ seq: violation, position: violation, playing: false, frozenOn: violation });
      return;
    }
    if (seq >= end) {
      this.emit({ seq: end, position: end, playing: false });
      return;
    }
    this.emit({ seq, position });
    this.handle = this.scheduler.request(this.tick);
  };

  step(delta: number): void {
    this.cancel();
    this.moveTo(this.state.seq + delta, { playing: false });
  }

  seek(seq: number): void {
    this.cancel();
    this.moveTo(seq, { playing: false });
  }

  setSpeed(speed: number): void {
    if (!(speed > 0)) return;
    this.emit({ speed });
  }

  selectTxn(txn: bigint | null): void {
    this.emit({ selectedTxn: txn });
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
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}
