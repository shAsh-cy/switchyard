import { idleLanes } from "../model/huntGrid.ts";
import { EngineError, type HuntLane, type HuntProgress, type HuntRequest, type HuntViolation, type ReplayResult, type SimEngine } from "../sim/engine.ts";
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

export type FoundHunt = Extract<HuntStatus, { kind: "found" }>;

/** The workers' lanes to draw, and those of the report before, which mark the seeds that ran since. */
export interface HuntLanes {
  readonly current: readonly HuntLane[];
  readonly previous: readonly HuntLane[] | undefined;
}

/** How long a found violation stays on screen before it is handed on (to the recorder). */
export const HANDOFF_MS = 2500;

/** One-shot timers, replaceable in tests. */
export interface HandoffTimer {
  start(fn: () => void, ms: number): () => void;
}

const windowTimer: HandoffTimer = {
  start: (fn, ms) => {
    const id = setTimeout(fn, ms);
    return () => {
      clearTimeout(id);
    };
  },
};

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

/**
 * Runs one hunt at a time and publishes its progress, the workers' lanes,
 * and the handoff of a found violation: started with a handoff, a hunt that
 * finds one calls it HANDOFF_MS later, unless the reader stays first.
 */
export class HuntSession {
  readonly status = new Store<HuntStatus>({ kind: "idle" });
  /** Seeds per second of the current or last hunt, oldest first, at most RATE_SAMPLES. */
  readonly rates = new Store<readonly number[]>([]);
  readonly lanes: Store<HuntLanes>;
  /** The found hunt waiting to be handed on, or null. */
  readonly handoff = new Store<FoundHunt | null>(null);
  private readonly engine: SimEngine;
  private readonly timer: HandoffTimer;
  private readonly history = new RateHistory();
  private abort: AbortController | null = null;
  private cancelHandoff: (() => void) | null = null;

  constructor(engine: SimEngine, timer: HandoffTimer = windowTimer) {
    this.engine = engine;
    this.timer = timer;
    this.lanes = new Store<HuntLanes>({ current: idleLanes(engine.capabilities.maxWorkers), previous: undefined });
    // The idle lanes follow the worker count, which grows once the simulator loads.
    engine.status.subscribe(() => {
      this.showLanes();
    });
    this.status.subscribe(() => {
      this.showLanes();
    });
  }

  private showLanes(): void {
    const s = this.status.get();
    const reported = s.kind === "idle" || s.kind === "error" ? undefined : s.progress.lanes;
    const was = this.lanes.get();
    if (reported === undefined) {
      const workers = this.engine.capabilities.maxWorkers;
      if (was.previous === undefined && was.current.length === workers && was.current.every((l) => l.explored === 0)) return;
      this.lanes.set({ current: idleLanes(workers), previous: undefined });
    } else if (reported !== was.current) {
      this.lanes.set({ current: reported, previous: was.current });
    }
  }

  /**
   * Starts a hunt, cancelling the one running and any pending handoff. When
   * it finds a violation and `handoff` is given, `handoff` is called with it
   * HANDOFF_MS later unless stay() is called first.
   */
  async start(request: HuntRequest, handoff?: (found: FoundHunt) => void): Promise<HuntStatus> {
    this.stay();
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
    const s = this.status.get();
    if (s.kind === "found" && handoff !== undefined && this.abort === null) this.schedule(s, handoff);
    return s;
  }

  private schedule(found: FoundHunt, handoff: (found: FoundHunt) => void): void {
    this.handoff.set(found);
    this.cancelHandoff = this.timer.start(() => {
      this.cancelHandoff = null;
      this.handoff.set(null);
      handoff(found);
    }, HANDOFF_MS);
  }

  /** Cancels the pending handoff, if any: the reader stays, opens the run now, or leaves the page. */
  stay(): void {
    this.cancelHandoff?.();
    this.cancelHandoff = null;
    this.handoff.set(null);
  }

  cancel(): void {
    this.stay();
    this.abort?.abort();
  }
}
