import type { TraceDecoder } from "../trace/decoder.ts";
import { ReplayState } from "./replay.ts";

export const DEFAULT_CHECKPOINT_INTERVAL = 1024;

/**
 * Snapshots of ReplayState every `interval` events. `stateAt` clones the
 * nearest checkpoint at or before the target and replays at most
 * `interval - 1` events, so seeking costs the same anywhere in the trace.
 */
export class CheckpointIndex {
  private readonly checkpoints: ReplayState[] = [];
  /** Total events replayed by stateAt, for tests and diagnostics. */
  replayed = 0;
  private readonly decoder: TraceDecoder;
  readonly interval: number;

  constructor(decoder: TraceDecoder, interval: number = DEFAULT_CHECKPOINT_INTERVAL) {
    this.decoder = decoder;
    this.interval = interval;
    if (!Number.isInteger(interval) || interval < 1) {
      throw new RangeError(`checkpoint interval ${interval}`);
    }
    const running = new ReplayState();
    this.checkpoints.push(running.clone());
    for (let s = 1; s <= decoder.length; s++) {
      running.apply(decoder, s);
      if (s % interval === 0) {
        this.checkpoints.push(running.clone());
      }
    }
  }

  get count(): number {
    return this.checkpoints.length;
  }

  /** The state after applying events 1..seq. seq 0 is the empty state. */
  stateAt(seq: number): ReplayState {
    const target = Math.max(0, Math.min(Math.floor(seq), this.decoder.length));
    const base = this.checkpoints[Math.floor(target / this.interval)];
    if (base === undefined) {
      throw new RangeError(`no checkpoint for ${target}`);
    }
    const state = base.clone();
    for (let s = state.seq + 1; s <= target; s++) {
      state.apply(this.decoder, s);
      this.replayed++;
    }
    return state;
  }
}
