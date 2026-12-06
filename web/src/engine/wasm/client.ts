import type { Workload } from "../../fixtures/catalog.ts";
import type { ReplayReply, SliceReply, SliceRequest, VersionInfo, WorkerRequest, WorkerResponse } from "./protocol.ts";

/** One end of a channel to a simulator worker. */
export interface WorkerPort {
  post(msg: WorkerRequest): void;
  onResponse(listener: (r: WorkerResponse) => void): void;
  /** Called when the worker fails outside a request, for example on a load error. */
  onError(listener: (message: string) => void): void;
  terminate(): void;
}

type Ok = Extract<WorkerResponse, { ok: true }>;
/** A request before it is given an id. */
type WithoutId<T> = T extends unknown ? Omit<T, "id"> : never;
type Request = WithoutId<WorkerRequest>;

interface Pending {
  resolve(r: Ok): void;
  reject(e: Error): void;
}

/** Sends requests to one worker and matches the responses by id. */
export class SimWorkerClient {
  private readonly port: WorkerPort;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private failure: string | null = null;

  constructor(port: WorkerPort) {
    this.port = port;
    port.onResponse((r) => {
      const p = this.pending.get(r.id);
      if (p === undefined) return;
      this.pending.delete(r.id);
      if (r.ok) p.resolve(r);
      else p.reject(new Error(r.error));
    });
    port.onError((message) => {
      this.fail(message);
    });
  }

  /** Requests sent and not yet answered. */
  get load(): number {
    return this.pending.size;
  }

  /** Compiles sim.wasm in the worker and starts it there: the module, for init of the other workers, and the version. */
  async compile(url: string): Promise<{ module: WebAssembly.Module; version: VersionInfo }> {
    const r = await this.request({ kind: "compile", url });
    if (r.kind !== "compile") throw new Error(`unexpected ${r.kind} reply to compile`);
    return { module: r.module, version: r.version };
  }

  async init(module: WebAssembly.Module): Promise<VersionInfo> {
    const r = await this.request({ kind: "init", module });
    if (r.kind !== "init") throw new Error(`unexpected ${r.kind} reply to init`);
    return r.version;
  }

  async replay(seed: string, profile: string, mutations: string, workload?: Workload): Promise<ReplayReply> {
    const r = await this.request(workload === undefined ? { kind: "replay", seed, profile, mutations } : { kind: "replay", seed, profile, mutations, workload });
    if (r.kind !== "replay") throw new Error(`unexpected ${r.kind} reply to replay`);
    return r.reply;
  }

  async slice(slice: SliceRequest): Promise<SliceReply> {
    const r = await this.request({ kind: "slice", slice });
    if (r.kind !== "slice") throw new Error(`unexpected ${r.kind} reply to slice`);
    return r.reply;
  }

  terminate(): void {
    this.fail("the worker was stopped");
    this.port.terminate();
  }

  private request(req: Request): Promise<Ok> {
    if (this.failure !== null) return Promise.reject(new Error(this.failure));
    const id = this.nextId++;
    return new Promise<Ok>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.port.post({ ...req, id });
    });
  }

  private fail(message: string): void {
    this.failure ??= message;
    for (const p of this.pending.values()) p.reject(new Error(message));
    this.pending.clear();
  }
}
