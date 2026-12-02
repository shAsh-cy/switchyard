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
} from "../sim/engine.ts";
import { SimWorkerClient, type WorkerPort } from "./client.ts";
import type { VersionInfo } from "./protocol.ts";

/** The first seed of every hunt, as in `switchyard-sim search`. */
export const HUNT_START = 1n;
/** Wall-clock length of one hunt slice in a worker. */
export const SLICE_MS = 30;
/** Seeds a hunt explores before it gives up (as make mutation-table). */
export const HUNT_MAX_SEEDS = 200_000;
/** The largest worker pool. */
export const MAX_WORKERS = 4;
/** Minimum interval between progress reports. */
const PROGRESS_EVERY_MS = 100;

export interface WasmEngineOptions {
  readonly clients: readonly SimWorkerClient[];
  readonly version: VersionInfo;
  readonly stories: readonly StoryInfo[];
  readonly now?: () => number;
  readonly sliceMs?: number;
  readonly maxSeeds?: number;
}

/** The lowest violating seed found so far by any worker. */
interface Lowest {
  seed: bigint | null;
  txn: bigint | null;
}

/**
 * Runs the Go simulator compiled to WebAssembly in a pool of Web Workers
 * that share one compiled module. A replay runs on the least busy worker. A
 * hunt runs on every worker: worker i explores seeds HUNT_START+i with a
 * stride of the pool size, in time slices, so the workers cover disjoint
 * seeds and a cancelled hunt stops within one slice. Workers keep going below
 * the lowest violating seed found so far, so a hunt reports the lowest
 * violating seed regardless of scheduling.
 */
export class WasmSimEngine implements SimEngine {
  readonly capabilities: EngineCapabilities;
  private readonly clients: readonly SimWorkerClient[];
  private readonly catalog: readonly StoryInfo[];
  private readonly now: () => number;
  private readonly sliceMs: number;
  private readonly maxSeeds: number;
  private readonly current: EngineStatus;

  constructor(opts: WasmEngineOptions) {
    if (opts.clients.length === 0) throw new Error("WasmSimEngine needs at least one worker");
    this.clients = opts.clients;
    this.catalog = opts.stories;
    this.now = opts.now ?? (() => performance.now());
    this.sliceMs = opts.sliceMs ?? SLICE_MS;
    this.maxSeeds = opts.maxSeeds ?? HUNT_MAX_SEEDS;
    this.capabilities = { kind: "wasm", anySeed: true, maxWorkers: opts.clients.length };
    const n = opts.clients.length;
    this.current = {
      state: "ready",
      detail: `The Go simulator (${opts.version.go}) runs in WebAssembly on ${n} ${n === 1 ? "worker" : "workers"}.`,
    };
  }

  status(): EngineStatus {
    return this.current;
  }

  subscribe(): () => void {
    // A started engine stays ready.
    return () => undefined;
  }

  stories(): readonly StoryInfo[] {
    return this.catalog;
  }

  async replay(req: ReplayRequest, signal?: AbortSignal): Promise<ReplayResult> {
    throwIfAborted(signal);
    const client = this.clients.reduce((a, b) => (b.load < a.load ? b : a));
    const r = await client.replay(req.seed.toString(), req.profile, req.mutations.join(","));
    throwIfAborted(signal);
    return { request: req, trace: r.trace, focusTxn: null };
  }

  async hunt(req: HuntRequest, onProgress: (p: HuntProgress) => void, signal?: AbortSignal): Promise<HuntResult> {
    throwIfAborted(signal);
    const workers = this.clients.length;
    const began = this.now();
    let explored = 0;
    let reported = -Infinity;
    const progress = (): HuntProgress => {
      const elapsedMs = this.now() - began;
      return { seedsExplored: explored, seedsPerSecond: elapsedMs > 0 ? (explored * 1000) / elapsedMs : 0, workers, elapsedMs };
    };
    const report = (force: boolean) => {
      const t = this.now();
      if (!force && t - reported < PROGRESS_EVERY_MS) return;
      reported = t;
      onProgress(progress());
    };
    const lowest: Lowest = { seed: null, txn: null };
    const lane = async (client: SimWorkerClient, first: bigint) => {
      let next = first;
      while (signal?.aborted !== true && explored < this.maxSeeds && (lowest.seed === null || next < lowest.seed)) {
        const r = await client.slice({
          start: next.toString(),
          step: workers.toString(),
          maxMillis: this.sliceMs,
          profile: req.profile,
          mutations: req.mutation,
        });
        explored += r.seedsTried;
        next = BigInt(r.nextSeed);
        if (r.found && r.seed !== undefined) {
          const seed = BigInt(r.seed);
          if (lowest.seed === null || seed < lowest.seed) {
            lowest.seed = seed;
            lowest.txn = r.txn === undefined ? null : BigInt(r.txn);
          }
        }
        report(false);
      }
    };
    report(true);
    await Promise.all(this.clients.map((c, i) => lane(c, HUNT_START + BigInt(i))));
    throwIfAborted(signal);
    report(true);
    if (lowest.seed === null) {
      return {
        found: false,
        progress: progress(),
        reason: `No seed from ${HUNT_START} violated an invariant with ${req.mutation} and profile ${req.profile} in ${explored} seeds (limit ${this.maxSeeds}).`,
      };
    }
    const replay = await this.replay({ seed: lowest.seed, profile: req.profile, mutations: [req.mutation] }, signal);
    return { found: true, progress: progress(), replay: { ...replay, focusTxn: lowest.txn } };
  }

  /** Stops every worker. The engine cannot be used afterwards. */
  dispose(): void {
    for (const c of this.clients) c.terminate();
  }
}

export interface StartOptions {
  /** URL of sim.wasm. */
  readonly wasmUrl: string;
  readonly workers: number;
  readonly createPort: () => WorkerPort;
  readonly stories: readonly StoryInfo[];
  readonly fetch?: (url: string) => Promise<Response>;
}

/** The pool size for a machine with the given number of logical processors. */
export function poolSize(hardwareConcurrency: number | undefined): number {
  return Math.max(1, Math.min(hardwareConcurrency ?? 1, MAX_WORKERS));
}

/**
 * Compiles sim.wasm once, with streaming compilation, then starts the
 * workers and hands each the compiled module.
 */
export async function startWasmEngine(opts: StartOptions): Promise<WasmSimEngine> {
  const fetchFn = opts.fetch ?? ((u: string) => fetch(u));
  const module = await compile(opts.wasmUrl, fetchFn);
  const clients = Array.from({ length: opts.workers }, () => new SimWorkerClient(opts.createPort()));
  try {
    const versions = await Promise.all(clients.map((c) => c.init(module)));
    const version = versions[0];
    if (version === undefined) throw new Error("no simulator worker started");
    return new WasmSimEngine({ clients, version, stories: opts.stories });
  } catch (e) {
    for (const c of clients) c.terminate();
    throw e;
  }
}

async function compile(url: string, fetchFn: (url: string) => Promise<Response>): Promise<WebAssembly.Module> {
  try {
    return await WebAssembly.compileStreaming(fetchFn(url));
  } catch {
    // compileStreaming needs the application/wasm content type; some servers
    // send another. Compile from the bytes instead, reporting HTTP errors.
    const res = await fetchFn(url);
    if (!res.ok) throw new Error(`sim.wasm: HTTP ${res.status}`);
    return WebAssembly.compile(await res.arrayBuffer());
  }
}
