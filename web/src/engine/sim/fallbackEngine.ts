import type { StoryInfo } from "../../fixtures/catalog.ts";
import {
  throwIfAborted,
  type EngineCapabilities,
  type EngineStatus,
  type HuntProgress,
  type HuntRequest,
  type HuntResult,
  type ReplayRequest,
  type ReplayResult,
  type SimEngine,
} from "./engine.ts";
import type { FixtureSimEngine } from "./fixtureEngine.ts";

export interface FallbackEngineOptions {
  readonly fixtures: FixtureSimEngine;
  /** Starts the simulator engine. Called once, by start() or by the first request that needs it. */
  readonly primary: () => Promise<SimEngine>;
}

/**
 * Serves the bundled traces at once and starts the simulator engine in the
 * background. Bundled runs always come from the fixtures (they are the same
 * bytes the simulator produces); other seeds and hunts wait for the
 * simulator. If it fails to start, the status reports the failure and every
 * request is served by the fixtures, which explain what they cannot do.
 */
export class FallbackSimEngine implements SimEngine {
  private readonly fixtures: FixtureSimEngine;
  private readonly startPrimary: () => Promise<SimEngine>;
  private readonly listeners = new Set<() => void>();
  private started: Promise<SimEngine | null> | null = null;
  private primary: SimEngine | null = null;
  private current: EngineStatus = { state: "loading" };

  constructor(opts: FallbackEngineOptions) {
    this.fixtures = opts.fixtures;
    this.startPrimary = opts.primary;
  }

  get capabilities(): EngineCapabilities {
    return (this.primary ?? this.fixtures).capabilities;
  }

  status(): EngineStatus {
    return this.current;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  stories(): readonly StoryInfo[] {
    return this.fixtures.stories();
  }

  /** Starts the simulator if it has not started. Resolves to it, or null when it failed. */
  start(): Promise<SimEngine | null> {
    this.started ??= this.startPrimary().then(
      (engine) => {
        this.primary = engine;
        engine.subscribe(() => {
          this.set(engine.status());
        });
        this.set(engine.status());
        return engine;
      },
      (e: unknown) => {
        this.set({ state: "wasm-failed", error: e instanceof Error ? e.message : String(e) });
        return null;
      },
    );
    return this.started;
  }

  async replay(req: ReplayRequest, signal?: AbortSignal): Promise<ReplayResult> {
    if (this.fixtures.bundles(req)) return this.fixtures.replay(req, signal);
    const engine = await this.start();
    throwIfAborted(signal);
    return (engine ?? this.fixtures).replay(req, signal);
  }

  async hunt(req: HuntRequest, onProgress: (p: HuntProgress) => void, signal?: AbortSignal): Promise<HuntResult> {
    const engine = await this.start();
    throwIfAborted(signal);
    return (engine ?? this.fixtures).hunt(req, onProgress, signal);
  }

  private set(status: EngineStatus): void {
    if (status === this.current) return;
    this.current = status;
    for (const l of this.listeners) l();
  }
}
