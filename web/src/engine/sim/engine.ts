import type { StoryInfo } from "../../fixtures/catalog.ts";
import type { MutationName, Profile } from "./params.ts";

export interface ReplayRequest {
  readonly seed: bigint;
  readonly profile: Profile;
  readonly mutations: readonly MutationName[];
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
}

export interface HuntProgress {
  readonly seedsExplored: number;
  readonly seedsPerSecond: number;
  readonly workers: number;
  readonly elapsedMs: number;
}

export type HuntResult =
  | { readonly found: true; readonly progress: HuntProgress; readonly replay: ReplayResult }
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
  /** Changes when status() changes. */
  readonly capabilities: EngineCapabilities;
  /** The current status; the same object until it changes. */
  status(): EngineStatus;
  /** Calls listener whenever status() or capabilities change. Returns an unsubscribe function. */
  subscribe(listener: () => void): () => void;
  /** Curated stories available without running anything. */
  stories(): readonly StoryInfo[];
  /** Runs one seed in record mode and returns its trace. */
  replay(req: ReplayRequest, signal?: AbortSignal): Promise<ReplayResult>;
  /** Searches seeds until one violates an invariant. */
  hunt(req: HuntRequest, onProgress: (p: HuntProgress) => void, signal?: AbortSignal): Promise<HuntResult>;
}

/** Throws EngineError "aborted" once signal is aborted. */
export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) {
    throw new EngineError("aborted", "cancelled");
  }
}

export function sameRequest(a: ReplayRequest, b: ReplayRequest): boolean {
  return (
    a.seed === b.seed &&
    a.profile === b.profile &&
    a.mutations.length === b.mutations.length &&
    a.mutations.every((m) => b.mutations.includes(m))
  );
}
