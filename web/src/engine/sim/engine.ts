import type { StoryInfo, Workload } from "../../fixtures/catalog.ts";
import type { Store } from "../session/store.ts";

export type { Workload };
import type { MutationName, Profile } from "./params.ts";

export interface ReplayRequest {
  readonly seed: bigint;
  readonly profile: Profile;
  readonly mutations: readonly MutationName[];
  /**
   * The simulator workload (payments, accounts, banks, fault phase). Absent
   * means the simulator's default; a bundled story records the one it needs.
   */
  readonly workload?: Workload;
}

export interface ReplayResult {
  readonly request: ReplayRequest;
  readonly trace: ArrayBuffer;
  /** Transaction to select first, when the source knows it. */
  readonly focusTxn: bigint | null;
}

export interface HuntRequest {
  readonly mutation: MutationName;
  readonly profile: Profile;
  /** The workload every searched seed runs with; absent means the default. */
  readonly workload?: Workload;
}

/**
 * What one worker of a hunt has explored. A worker runs the seeds first,
 * first+step, first+2*step, ... in order, so its explored seeds are the first
 * `explored` of that sequence.
 */
export interface HuntLane {
  /** The first seed of the worker; null when its seeds are not a stride (the bundled seeds). */
  readonly first: bigint | null;
  readonly step: bigint;
  /** Seeds this worker has run. */
  readonly explored: number;
  /** The lowest violating seed this worker found, if any. */
  readonly found: bigint | null;
  /** Index of the found seed in the worker's sequence (0 for its first seed), or null. */
  readonly foundIndex: number | null;
  /** The worker has stopped. */
  readonly done: boolean;
}

export interface HuntProgress {
  readonly seedsExplored: number;
  readonly seedsPerSecond: number;
  readonly workers: number;
  readonly elapsedMs: number;
  /** One entry per worker, in worker order. Absent before the first report. */
  readonly lanes?: readonly HuntLane[];
}

/** The violation a hunt found. */
export interface HuntViolation {
  readonly seed: bigint;
  /** InvariantID of the first invariant that broke, when the engine reports it. */
  readonly invariant: number | null;
}

export type HuntResult =
  | { readonly found: true; readonly progress: HuntProgress; readonly replay: ReplayResult; readonly violation: HuntViolation }
  | { readonly found: false; readonly progress: HuntProgress; readonly reason: string };

export interface EngineCapabilities {
  readonly kind: "fixture" | "wasm";
  /** Can replay any seed, not only bundled ones. */
  readonly anySeed: boolean;
  readonly maxWorkers: number;
}

export type EngineStatus =
  | { readonly state: "loading" }
  | { readonly state: "ready"; readonly detail: string }
  | { readonly state: "fixture-only"; readonly detail: string }
  | { readonly state: "wasm-failed"; readonly error: string };

export type EngineErrorCode = "unavailable" | "aborted" | "load-failed";

export class EngineError extends Error {
  readonly code: EngineErrorCode;
  constructor(code: EngineErrorCode, message: string) {
    super(message);
    this.name = "EngineError";
    this.code = code;
  }
}

/**
 * Runs the simulator. Implementations: WasmSimEngine (the Go simulator in
 * Web Workers), FixtureSimEngine (bundled recorded traces), and
 * FallbackSimEngine, which serves the bundled traces while WebAssembly loads
 * and keeps serving them if it fails. Views depend on this interface only.
 */
export interface SimEngine {
  /** Changes when the status changes. */
  readonly capabilities: EngineCapabilities;
  /** The current status, the same object until it changes; its listeners also hear of a change of capabilities. */
  readonly status: ReadonlyStore<EngineStatus>;
  /** Curated stories available without running anything. */
  stories(): readonly StoryInfo[];
  /** Runs one seed in record mode and returns its trace. */
  replay(req: ReplayRequest, signal?: AbortSignal): Promise<ReplayResult>;
  /** Searches seeds until one violates an invariant. */
  hunt(req: HuntRequest, onProgress: (p: HuntProgress) => void, signal?: AbortSignal): Promise<HuntResult>;
}

/** A store that the holder only reads. */
export type ReadonlyStore<T> = Pick<Store<T>, "get" | "subscribe">;

/** Throws EngineError "aborted" once signal is aborted. */
export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) {
    throw new EngineError("aborted", "cancelled");
  }
}

export function sameWorkload(a: Workload, b: Workload): boolean {
  return a.payments === b.payments && a.accounts === b.accounts && a.banks === b.banks && a.faultPhaseMs === b.faultPhaseMs;
}

/**
 * Reports whether two requests name the same run. A request without a
 * workload matches on seed, profile, and mutations alone (links made before
 * workloads existed name no workload); two workloads must be equal.
 */
export function sameRequest(a: ReplayRequest, b: ReplayRequest): boolean {
  return (
    a.seed === b.seed &&
    a.profile === b.profile &&
    a.mutations.length === b.mutations.length &&
    a.mutations.every((m) => b.mutations.includes(m)) &&
    (a.workload === undefined || b.workload === undefined || sameWorkload(a.workload, b.workload))
  );
}
