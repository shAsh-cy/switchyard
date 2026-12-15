import { EventKind } from "../../gen/constants.ts";
import { STORIES, storyUrl, type StoryInfo } from "../../fixtures/catalog.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import {
  EngineError,
  sameRequest,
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
import { Store } from "../session/store.ts";
import { mutationBits } from "./params.ts";

/** Loads the bytes of a bundled story. */
export interface FixtureSource {
  load(story: StoryInfo): Promise<ArrayBuffer>;
}

/** Fetches stories from the URLs Vite emits for them. */
export class FetchFixtureSource implements FixtureSource {
  async load(story: StoryInfo): Promise<ArrayBuffer> {
    const res = await fetch(storyUrl(story));
    if (!res.ok) {
      throw new EngineError("load-failed", `fixture ${story.file}: HTTP ${res.status}`);
    }
    return res.arrayBuffer();
  }
}

export interface FixtureEngineOptions {
  readonly source: FixtureSource;
  readonly stories?: readonly StoryInfo[];
  readonly now?: () => number;
}

/**
 * Serves the bundled traces, which scripts/record-fixtures.sh recorded from
 * the Go simulator. Used for first paint, tests, and as the fallback when
 * WebAssembly is unavailable. It can replay only the seeds it bundles, and a
 * hunt only examines those seeds. The first request for any story loads
 * every story, in parallel, and keeps them: after that no request of the
 * engine goes to the network (ADR 0030).
 */
export class FixtureSimEngine implements SimEngine {
  readonly capabilities: EngineCapabilities = { kind: "fixture", anySeed: false, maxWorkers: 1 };
  private readonly source: FixtureSource;
  private readonly catalog: readonly StoryInfo[];
  private readonly now: () => number;
  private readonly cache = new Map<string, Promise<ArrayBuffer>>();
  /** The status of a fixture engine never changes. */
  readonly status: Store<EngineStatus>;

  constructor(opts: FixtureEngineOptions) {
    this.source = opts.source;
    this.catalog = opts.stories ?? STORIES;
    this.now = opts.now ?? (() => performance.now());
    this.status = new Store<EngineStatus>({
      state: "fixture-only",
      detail: `Bundled recorded traces only (${this.catalog.length} seeds).`,
    });
  }

  stories(): readonly StoryInfo[] {
    return this.catalog;
  }

  /** Reports whether req is one of the bundled runs. */
  bundles(req: ReplayRequest): boolean {
    return this.catalog.some((s) => sameRequest(s, req));
  }

  /**
   * Starts loading every bundled story that is not loaded or loading, all at
   * once. Resolves when they have all settled; a story that failed to load
   * is tried again by the next call.
   */
  async preload(): Promise<void> {
    await Promise.allSettled(this.catalog.map((s) => this.fetch(s)));
  }

  private fetch(story: StoryInfo): Promise<ArrayBuffer> {
    let p = this.cache.get(story.id);
    if (p === undefined) {
      p = this.source.load(story);
      this.cache.set(story.id, p);
      p.catch(() => this.cache.delete(story.id));
    }
    return p;
  }

  private load(story: StoryInfo): Promise<ArrayBuffer> {
    void this.preload();
    return this.fetch(story);
  }

  private result(story: StoryInfo, trace: ArrayBuffer): ReplayResult {
    return {
      request: { seed: story.seed, profile: story.profile, mutations: story.mutations, workload: story.workload },
      // Callers may transfer or keep the buffer; hand out a copy so the cache stays intact.
      trace: trace.slice(0),
      focusTxn: story.focusTxn,
    };
  }

  async replay(req: ReplayRequest, signal?: AbortSignal): Promise<ReplayResult> {
    throwIfAborted(signal);
    const story = this.catalog.find((s) => sameRequest(s, req));
    if (story === undefined) {
      const bundled = this.catalog.map((s) => describeStory(s)).join("; ");
      throw new EngineError(
        "unavailable",
        `Seed ${req.seed} with profile ${req.profile} and ${req.mutations.length > 0 ? req.mutations.join(", ") : "no mutation"} needs the WebAssembly simulator, which is not available. Bundled: ${bundled}.`,
      );
    }
    const trace = await this.load(story);
    throwIfAborted(signal);
    return this.result(story, trace);
  }

  async hunt(req: HuntRequest, onProgress: (p: HuntProgress) => void, signal?: AbortSignal): Promise<HuntResult> {
    const start = this.now();
    let explored = 0;
    let found: { seed: bigint; index: number } | null = null;
    let done = false;
    const progress = (): HuntProgress => {
      const elapsedMs = this.now() - start;
      return {
        seedsExplored: explored,
        seedsPerSecond: elapsedMs > 0 ? (explored * 1000) / elapsedMs : 0,
        workers: 1,
        elapsedMs,
        // The bundled seeds are not a stride, so the lane has no first seed.
        lanes: [{ first: null, step: 1n, explored, found: found?.seed ?? null, foundIndex: found?.index ?? null, done }],
      };
    };
    const want = mutationBits([req.mutation]);
    const candidates = this.catalog.filter((s) => s.profile === req.profile);
    onProgress(progress());
    for (const story of candidates) {
      throwIfAborted(signal);
      // Yield so progress paints and cancellation is observed between seeds.
      await new Promise((resolve) => setTimeout(resolve, 0));
      throwIfAborted(signal);
      const trace = await this.load(story);
      explored++;
      const d = new BinaryTraceDecoder(trace);
      const v = (d.header.mutationBits & want) === want ? lastViolation(d) : 0;
      if (v !== 0) {
        found = { seed: story.seed, index: explored - 1 };
        done = true;
        const p = progress();
        onProgress(p);
        return { found: true, progress: p, replay: this.result(story, trace), violation: { seed: story.seed, invariant: d.result(v) } };
      }
      onProgress(progress());
    }
    // A hunt cancelled before or between seeds rejects, even when no bundled
    // seed was a candidate.
    throwIfAborted(signal);
    done = true;
    return {
      found: false,
      progress: progress(),
      reason: `None of the ${explored} bundled seeds runs ${req.mutation} with profile ${req.profile}. Hunting it needs the WebAssembly simulator, which is not available.`,
    };
  }
}

function lastViolation(d: BinaryTraceDecoder): number {
  for (let s = d.length; s >= 1; s--) {
    if (d.kind(s) === EventKind.EvViolation) return s;
  }
  return 0;
}

function describeStory(s: StoryInfo): string {
  const muts = s.mutations.length > 0 ? ` ${s.mutations.join(",")}` : "";
  return `seed ${s.seed} ${s.profile}${muts}`;
}
