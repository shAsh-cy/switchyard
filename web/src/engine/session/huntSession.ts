import { EngineError, type HuntProgress, type HuntRequest, type HuntViolation, type ReplayResult, type SimEngine } from "../sim/engine.ts";
import { Store } from "./store.ts";

export type HuntStatus =
  | { readonly kind: "idle" }
  | { readonly kind: "running"; readonly request: HuntRequest; readonly progress: HuntProgress }
  | {
      readonly kind: "found";
      readonly request: HuntRequest;
      readonly progress: HuntProgress;
      readonly replay: ReplayResult;
      readonly violation: HuntViolation;
    }
  | { readonly kind: "not-found"; readonly request: HuntRequest; readonly progress: HuntProgress; readonly reason: string }
  | { readonly kind: "cancelled"; readonly request: HuntRequest; readonly progress: HuntProgress }
  | { readonly kind: "error"; readonly request: HuntRequest; readonly message: string };

const zero: HuntProgress = { seedsExplored: 0, seedsPerSecond: 0, workers: 0, elapsedMs: 0 };

/** How many throughput samples the sparkline keeps. */
export const RATE_SAMPLES = 60;
/** The shortest interval one throughput sample covers, so that bursts of reports do not spike it. */
export const RATE_MIN_INTERVAL_MS = 200;

/**
 * Seeds per second over successive intervals of a hunt, from its progress
 * reports. The rate in HuntProgress averages from the start; this shows how
 * the rate moves.
 */
export class RateHistory {
  private samples: readonly number[] = [];
  private lastSeeds = 0;
  private lastMs = 0;

  reset(): void {
    this.samples = [];
    this.lastSeeds = 0;
    this.lastMs = 0;
  }

  /** Adds a report. Returns the samples (a new array) when it added one, otherwise null. */
  add(p: HuntProgress): readonly number[] | null {
    const dt = p.elapsedMs - this.lastMs;
    if (dt < RATE_MIN_INTERVAL_MS) return null;
    const rate = ((p.seedsExplored - this.lastSeeds) * 1000) / dt;
    this.lastSeeds = p.seedsExplored;
    this.lastMs = p.elapsedMs;
    this.samples = [...this.samples, Math.max(0, rate)].slice(-RATE_SAMPLES);
    return this.samples;
  }
}

/** Runs one hunt at a time and publishes its progress. */
export class HuntSession {
  readonly status = new Store<HuntStatus>({ kind: "idle" });
  /** Seeds per second of the current or last hunt, oldest first, at most RATE_SAMPLES. */
  readonly rates = new Store<readonly number[]>([]);
  private readonly engine: SimEngine;
  private readonly history = new RateHistory();
  private abort: AbortController | null = null;

  constructor(engine: SimEngine) {
    this.engine = engine;
  }

  async start(request: HuntRequest): Promise<HuntStatus> {
    this.abort?.abort();
    const abort = new AbortController();
    this.abort = abort;
    let last = zero;
    this.history.reset();
    this.rates.set([]);
    this.status.set({ kind: "running", request, progress: zero });
    try {
      const r = await this.engine.hunt(
        request,
        (progress) => {
          last = progress;
          if (abort.signal.aborted) return;
          const rates = this.history.add(progress);
          if (rates !== null) this.rates.set(rates);
          this.status.set({ kind: "running", request, progress });
        },
        abort.signal,
      );
      if (abort.signal.aborted) return this.status.get();
      this.status.set(
        r.found
          ? { kind: "found", request, progress: r.progress, replay: r.replay, violation: r.violation }
          : { kind: "not-found", request, progress: r.progress, reason: r.reason },
      );
    } catch (e) {
      // A newer hunt replaced this one; it owns the status now.
      if (this.abort !== abort) return this.status.get();
      if (e instanceof EngineError && e.code === "aborted") {
        this.status.set({ kind: "cancelled", request, progress: last });
      } else {
        this.status.set({ kind: "error", request, message: e instanceof Error ? e.message : String(e) });
      }
    } finally {
      if (this.abort === abort) this.abort = null;
    }
    return this.status.get();
  }

  cancel(): void {
    this.abort?.abort();
  }
}
