import { EventKind } from "../../gen/constants.ts";
import { STORIES, storyUrl, type StoryInfo } from "../../fixtures/catalog.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import {
  EngineError,
  sameRequest,
  type EngineCapabilities,
  type EngineStatus,
  type HuntProgress,
  type HuntRequest,
  type HuntResult,
  type ReplayRequest,
  type ReplayResult,
  type SimEngine,
} from "./engine.ts";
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
  /** Set when a WebAssembly engine was expected but failed to start. */
  readonly wasmError?: string;
  readonly now?: () => number;
}

/**
 * Serves bundled, synthetic traces. Used for first paint, tests, and as the
 * fallback when WebAssembly is unavailable. It can replay only the seeds it
 * bundles, and a hunt only examines those seeds.
 */
export class FixtureSimEngine implements SimEngine {
  readonly capabilities: EngineCapabilities = { kind: "fixture", anySeed: false, maxWorkers: 1 };
  private readonly source: FixtureSource;
  private readonly catalog: readonly StoryInfo[];
  private readonly wasmError: string | undefined;
  private readonly now: () => number;
  private readonly cache = new Map<string, Promise<ArrayBuffer>>();

  constructor(opts: FixtureEngineOptions) {
    this.source = opts.source;
    this.catalog = opts.stories ?? STORIES;
    this.wasmError = opts.wasmError;
    this.now = opts.now ?? (() => performance.now());
  }

  status(): EngineStatus {
    if (this.wasmError !== undefined) {
      return { state: "wasm-failed", error: this.wasmError };
    }
    return {
      state: "fixture-only",
      detail: `Bundled synthetic traces only (${this.catalog.length} seeds). The WebAssembly simulator is not built yet.`,
    };
  }

  stories(): readonly StoryInfo[] {
    return this.catalog;
  }

  private load(story: StoryInfo): Promise<ArrayBuffer> {
    let p = this.cache.get(story.id);
    if (p === undefined) {
      p = this.source.load(story);
      this.cache.set(story.id, p);
      p.catch(() => this.cache.delete(story.id));
    }
    return p;
  }

  private result(story: StoryInfo, trace: ArrayBuffer): ReplayResult {
    return {
      request: { seed: story.seed, profile: story.profile, mutations: story.mutations },
      // Callers may transfer or keep the buffer; hand out a copy so the cache stays intact.
      trace: trace.slice(0),
      synthetic: true,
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
        `Seed ${req.seed} with profile ${req.profile} and ${req.mutations.length > 0 ? req.mutations.join(", ") : "no mutation"} needs the WebAssembly simulator, which is not built yet. Bundled: ${bundled}.`,
      );
    }
    const trace = await this.load(story);
    throwIfAborted(signal);
    return this.result(story, trace);
  }

  async hunt(req: HuntRequest, onProgress: (p: HuntProgress) => void, signal?: AbortSignal): Promise<HuntResult> {
    const start = this.now();
    let explored = 0;
    const progress = (): HuntProgress => {
      const elapsedMs = this.now() - start;
      return {
        seedsExplored: explored,
        seedsPerSecond: elapsedMs > 0 ? (explored * 1000) / elapsedMs : 0,
        workers: 1,
        elapsedMs,
      };
    };
    const want = mutationBits([req.mutation]);
    onProgress(progress());
    for (const story of this.catalog) {
      throwIfAborted(signal);
      // Yield so progress paints and cancellation is observed between seeds.
      await new Promise((resolve) => setTimeout(resolve, 0));
      throwIfAborted(signal);
      const trace = await this.load(story);
      explored++;
      const d = new BinaryTraceDecoder(trace);
      const matches = (d.header.mutationBits & want) === want && lastViolation(d) !== 0;
      onProgress(progress());
      if (matches) {
        return { found: true, progress: progress(), replay: this.result(story, trace) };
      }
    }
    return {
      found: false,
      progress: progress(),
      reason: `None of the ${explored} bundled seeds runs ${req.mutation}. Hunting other mutations needs the WebAssembly simulator, which is not built yet.`,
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

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) {
    throw new EngineError("aborted", "cancelled");
  }
}
