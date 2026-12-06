import type { GoSimApi, WorkerRequest, WorkerResponse } from "./protocol.ts";

/** Instantiates the compiled simulator and returns its API. */
export type ApiLoader = (module: WebAssembly.Module) => Promise<GoSimApi>;

/** Compiles sim.wasm from its URL (compileWasm). */
export type Compiler = (url: string) => Promise<WebAssembly.Module>;

export type Post = (msg: WorkerResponse, transfer: Transferable[]) => void;

/**
 * The worker side of the protocol: turns requests into calls of the Go API
 * and posts the answers. Each call is one coarse crossing of the Go/JS
 * boundary: a whole replay, or one time slice of a hunt.
 */
export class SimWorkerHost {
  private readonly post: Post;
  private readonly load: ApiLoader;
  private readonly compile: Compiler;
  private api: GoSimApi | null = null;

  constructor(post: Post, load: ApiLoader, compile: Compiler) {
    this.post = post;
    this.load = load;
    this.compile = compile;
  }

  async handle(req: WorkerRequest): Promise<void> {
    try {
      await this.dispatch(req);
    } catch (e) {
      this.post({ id: req.id, ok: false, error: e instanceof Error ? e.message : String(e) }, []);
    }
  }

  private async dispatch(req: WorkerRequest): Promise<void> {
    if (req.kind === "compile") {
      const module = await this.compile(req.url);
      this.api = await this.load(module);
      this.post({ id: req.id, ok: true, kind: "compile", version: this.api.version(), module }, []);
      return;
    }
    if (req.kind === "init") {
      this.api = await this.load(req.module);
      this.post({ id: req.id, ok: true, kind: "init", version: this.api.version() }, []);
      return;
    }
    const api = this.api;
    if (api === null) throw new Error("the simulator worker is not initialised");
    if (req.kind === "replay") {
      const r = req.workload === undefined ? api.replay(req.seed, req.profile, req.mutations) : api.replay(req.seed, req.profile, req.mutations, req.workload);
      if ("error" in r) throw new Error(r.error);
      const trace = ownBuffer(r.trace);
      this.post({ id: req.id, ok: true, kind: "replay", reply: { trace, stateHash: r.stateHash, events: r.events } }, [trace]);
      return;
    }
    const s = req.slice;
    const r = s.workload === undefined
      ? api.hunt(s.start, s.step, s.maxMillis, s.profile, s.mutations)
      : api.hunt(s.start, s.step, s.maxMillis, s.profile, s.mutations, s.workload);
    if ("error" in r) throw new Error(r.error);
    this.post({ id: req.id, ok: true, kind: "slice", reply: r }, []);
  }
}

/** The bytes of view as an ArrayBuffer that can be transferred whole. */
function ownBuffer(view: Uint8Array): ArrayBuffer {
  const b = view.buffer;
  if (b instanceof ArrayBuffer && view.byteOffset === 0 && view.byteLength === b.byteLength) return b;
  return view.slice().buffer;
}
