import { EngineError, type HuntProgress, type HuntRequest, type ReplayResult, type SimEngine } from "../sim/engine.ts";
import { Store } from "./store.ts";

export type HuntStatus =
  | { readonly kind: "idle" }
  | { readonly kind: "running"; readonly request: HuntRequest; readonly progress: HuntProgress }
  | { readonly kind: "found"; readonly request: HuntRequest; readonly progress: HuntProgress; readonly replay: ReplayResult }
  | { readonly kind: "not-found"; readonly request: HuntRequest; readonly progress: HuntProgress; readonly reason: string }
  | { readonly kind: "cancelled"; readonly request: HuntRequest; readonly progress: HuntProgress }
  | { readonly kind: "error"; readonly request: HuntRequest; readonly message: string };

const zero: HuntProgress = { seedsExplored: 0, seedsPerSecond: 0, workers: 0, elapsedMs: 0 };

/** Runs one hunt at a time and publishes its progress. */
export class HuntSession {
  readonly status = new Store<HuntStatus>({ kind: "idle" });
  private readonly engine: SimEngine;
  private abort: AbortController | null = null;

  constructor(engine: SimEngine) {
    this.engine = engine;
  }

  async start(request: HuntRequest): Promise<HuntStatus> {
    this.abort?.abort();
    const abort = new AbortController();
    this.abort = abort;
    let last = zero;
    this.status.set({ kind: "running", request, progress: zero });
    try {
      const r = await this.engine.hunt(
        request,
        (progress) => {
          last = progress;
          if (!abort.signal.aborted) this.status.set({ kind: "running", request, progress });
        },
        abort.signal,
      );
      if (abort.signal.aborted) return this.status.get();
      this.status.set(
        r.found
          ? { kind: "found", request, progress: r.progress, replay: r.replay }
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
