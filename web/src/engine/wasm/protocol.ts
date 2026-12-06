// Messages between the main thread and a simulator worker, and the API that
// cmd/switchyard-wasm defines on the worker's global object. Seeds and
// transaction ids are decimal strings, because JavaScript numbers cannot hold
// every 64-bit value. Traces cross as transferred ArrayBuffers.

import type { Workload } from "../../fixtures/catalog.ts";

/** What switchyard.version() returns. */
export interface VersionInfo {
  readonly traceVersion: number;
  readonly mutations: boolean;
  readonly go: string;
}

/** Arguments of one hunt slice: seeds start, start+step, ... for maxMillis. */
export interface SliceRequest {
  readonly start: string;
  readonly step: string;
  readonly maxMillis: number;
  readonly profile: string;
  /** Comma-separated mutation names, for example "M09". */
  readonly mutations: string;
  /** The simulator workload; absent means the default. */
  readonly workload?: Workload;
}

export interface SliceReply {
  readonly seedsTried: number;
  readonly events: number;
  readonly nextSeed: string;
  readonly found: boolean;
  /** Set when found. */
  readonly seed?: string;
  readonly invariant?: number;
  readonly txn?: string;
}

export interface ReplayReply {
  readonly trace: ArrayBuffer;
  readonly stateHash: string;
  readonly events: number;
}

export type WorkerRequest =
  /** Compile sim.wasm from its URL in the worker, start it, and send the compiled module back for the other workers. */
  | { readonly kind: "compile"; readonly id: number; readonly url: string }
  | { readonly kind: "init"; readonly id: number; readonly module: WebAssembly.Module }
  | {
      readonly kind: "replay";
      readonly id: number;
      readonly seed: string;
      readonly profile: string;
      readonly mutations: string;
      readonly workload?: Workload;
    }
  | { readonly kind: "slice"; readonly id: number; readonly slice: SliceRequest };

export type WorkerResponse =
  | { readonly id: number; readonly ok: true; readonly kind: "compile"; readonly version: VersionInfo; readonly module: WebAssembly.Module }
  | { readonly id: number; readonly ok: true; readonly kind: "init"; readonly version: VersionInfo }
  | { readonly id: number; readonly ok: true; readonly kind: "replay"; readonly reply: ReplayReply }
  | { readonly id: number; readonly ok: true; readonly kind: "slice"; readonly reply: SliceReply }
  | { readonly id: number; readonly ok: false; readonly error: string };

interface GoError {
  readonly error: string;
}

/** The global `switchyard` object defined by cmd/switchyard-wasm. */
export interface GoSimApi {
  replay(seed: string, profile: string, mutations: string, workload?: Workload): GoError | { readonly trace: Uint8Array; readonly stateHash: string; readonly events: number };
  hunt(start: string, step: string, maxMillis: number, profile: string, mutations: string, workload?: Workload): GoError | SliceReply;
  version(): VersionInfo;
}
