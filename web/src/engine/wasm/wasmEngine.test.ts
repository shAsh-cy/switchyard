import { describe, expect, it } from "vitest";
import { STORIES } from "../../fixtures/catalog.ts";
import { EngineError, type HuntProgress, type Workload } from "../sim/engine.ts";
import { SimWorkerClient, type WorkerPort } from "./client.ts";
import { compileWasm } from "./compile.ts";
import type { GoSimApi, SliceReply, VersionInfo, WorkerRequest, WorkerResponse } from "./protocol.ts";
import { poolSize, startWasmEngine, WasmSimEngine } from "./wasmEngine.ts";
import { SimWorkerHost } from "./workerHost.ts";

// The smallest valid WebAssembly module: magic and version.
const EMPTY_WASM = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
const version: VersionInfo = { traceVersion: 1, mutations: true, go: "go-test" };

/**
 * Stands in for cmd/switchyard-wasm: every slice runs seedsPerSlice seeds,
 * and the seeds in `violating` violate an invariant.
 */
class FakeApi implements GoSimApi {
  readonly slices: { start: bigint; step: bigint }[] = [];
  readonly replays: string[] = [];
  /** The workload argument of every call, "none" when it was absent. */
  readonly workloads: string[] = [];
  readonly violating: Set<bigint>;
  readonly seedsPerSlice: number;
  failWith: string | null = null;

  constructor(violating: Iterable<bigint>, seedsPerSlice = 3) {
    this.violating = new Set(violating);
    this.seedsPerSlice = seedsPerSlice;
  }

  replay(seed: string, profile: string, mutations: string, ...rest: [Workload?]) {
    this.replays.push(`${seed} ${profile} ${mutations}`);
    this.workloads.push(rest.length === 0 ? "none" : JSON.stringify(rest[0]));
    return { trace: new Uint8Array([1, 2, 3, Number(BigInt(seed) % 256n)]), stateHash: "0x1", events: 4 };
  }

  hunt(start: string, step: string, _ms: number, _profile: string, _mutations: string, ...rest: [Workload?]): { error: string } | SliceReply {
    if (this.failWith !== null) return { error: this.failWith };
    this.workloads.push(rest.length === 0 ? "none" : JSON.stringify(rest[0]));
    const s0 = BigInt(start);
    const d = BigInt(step);
    this.slices.push({ start: s0, step: d });
    let seed = s0;
    for (let i = 1; i <= this.seedsPerSlice; i++, seed += d) {
      if (this.violating.has(seed)) {
        return { seedsTried: i, events: i * 10, nextSeed: (seed + d).toString(), found: true, seed: seed.toString(), invariant: 4, txn: "56" };
      }
    }
    return { seedsTried: this.seedsPerSlice, events: 30, nextSeed: seed.toString(), found: false };
  }

  version(): VersionInfo {
    return version;
  }
}

/** A worker port that runs a SimWorkerHost on the same thread, answering asynchronously. */
class LocalPort implements WorkerPort {
  readonly api: FakeApi;
  readonly transfers: Transferable[][] = [];
  private listener: (r: WorkerResponse) => void = () => undefined;
  private errorListener: (m: string) => void = () => undefined;
  private readonly host: SimWorkerHost;
  terminated = false;

  /** fetchFn serves sim.wasm to the worker's compile request. */
  constructor(api: FakeApi, fetchFn: (url: string) => Promise<Response> = () => Promise.reject(new Error("no sim.wasm here"))) {
    this.api = api;
    this.host = new SimWorkerHost(
      (msg, transfer) => {
        this.transfers.push(transfer);
        setTimeout(() => {
          this.listener(msg);
        }, 0);
      },
      () => Promise.resolve(api),
      (url) => compileWasm(url, fetchFn),
    );
  }

  post(msg: WorkerRequest): void {
    setTimeout(() => void this.host.handle(msg), 0);
  }

  onResponse(listener: (r: WorkerResponse) => void): void {
    this.listener = listener;
  }

  onError(listener: (m: string) => void): void {
    this.errorListener = listener;
  }

  crash(message: string): void {
    this.errorListener(message);
  }

  terminate(): void {
    this.terminated = true;
  }
}

async function pool(apis: FakeApi[], opts: { maxSeeds?: number } = {}) {
  const ports = apis.map((a) => new LocalPort(a));
  const clients = ports.map((p) => new SimWorkerClient(p));
  const module = new WebAssembly.Module(EMPTY_WASM);
  await Promise.all(clients.map((c) => c.init(module)));
  let t = 0;
  const engine = new WasmSimEngine({ clients, version, stories: STORIES, now: () => (t += 5), ...opts });
  return { engine, ports };
}

describe("WasmSimEngine", () => {
  it("reports a ready status and its pool size", async () => {
    const { engine } = await pool([new FakeApi([]), new FakeApi([])]);
    expect(engine.capabilities).toEqual({ kind: "wasm", anySeed: true, maxWorkers: 2 });
    expect(engine.status()).toEqual({ state: "ready", detail: "The Go simulator (go-test) runs in WebAssembly on 2 workers." });
    expect(engine.stories()).toBe(STORIES);
  });

  it("replays on a worker and transfers the trace buffer", async () => {
    const api = new FakeApi([]);
    const { engine, ports } = await pool([api]);
    const r = await engine.replay({ seed: 18446744073709551615n, profile: "lossy", mutations: ["M01", "M04"] });
    expect(api.replays).toEqual(["18446744073709551615 lossy M01,M04"]);
    expect(new Uint8Array(r.trace)).toEqual(new Uint8Array([1, 2, 3, 0xff]));
    expect(ports[0]?.transfers.at(-1)).toEqual([r.trace]);
    expect(r.focusTxn).toBeNull();
  });

  it("splits a hunt into disjoint strided seed ranges and reports the lowest violating seed", async () => {
    // Worker 0 runs 1, 4, 7, ... and meets 7 in its first slice; worker 1
    // runs 2, 5, ... and meets 5. Worker 2 must keep going below 5.
    const apis = [new FakeApi([7n, 5n]), new FakeApi([7n, 5n]), new FakeApi([7n, 5n])];
    const { engine } = await pool(apis);
    const seen: HuntProgress[] = [];
    const r = await engine.hunt({ mutation: "M09", profile: "swarm" }, (p) => seen.push(p));
    expect(r.found).toBe(true);
    if (!r.found) return;
    expect(r.replay.request).toEqual({ seed: 5n, profile: "swarm", mutations: ["M09"] });
    expect(r.replay.focusTxn).toBe(56n);
    expect(apis.map((a) => a.slices[0])).toEqual([
      { start: 1n, step: 3n },
      { start: 2n, step: 3n },
      { start: 3n, step: 3n },
    ]);
    expect(r.progress.workers).toBe(3);
    expect(r.progress.seedsExplored).toBe(3 + 2 + 3);
    expect(seen[0]?.seedsExplored).toBe(0);
    expect(r.violation).toEqual({ seed: 5n, invariant: 4 });
    // Each worker reports its own stride and progress; the lanes add up to the total.
    expect(r.progress.lanes).toEqual([
      { first: 1n, step: 3n, explored: 3, found: 7n, foundIndex: 2, done: true },
      { first: 2n, step: 3n, explored: 2, found: 5n, foundIndex: 1, done: true },
      { first: 3n, step: 3n, explored: 3, found: null, foundIndex: null, done: true },
    ]);
    expect(seen[0]?.lanes?.map((l) => l.explored)).toEqual([0, 0, 0]);
  });

  it("passes a request's workload to every replay and hunt slice, and none when absent", async () => {
    const workload: Workload = { payments: 5, accounts: 1, banks: 2, faultPhaseMs: 2000 };
    const api = new FakeApi([4n]);
    const { engine } = await pool([api]);
    await engine.replay({ seed: 9n, profile: "calm", mutations: [] });
    expect(api.workloads).toEqual(["none"]);
    const r = await engine.hunt({ mutation: "M05", profile: "swarm", workload }, () => undefined);
    expect(r.found).toBe(true);
    if (!r.found) return;
    expect(r.replay.request.workload).toEqual(workload);
    expect(api.workloads.slice(1)).toEqual(api.workloads.slice(1).map(() => JSON.stringify(workload)));
    expect(api.workloads.length).toBeGreaterThan(2);
  });

  it("gives up after the seed limit", async () => {
    const { engine } = await pool([new FakeApi([]), new FakeApi([])], { maxSeeds: 12 });
    const r = await engine.hunt({ mutation: "M01", profile: "calm" }, () => undefined);
    expect(r.found).toBe(false);
    if (r.found) return;
    // Each worker checks the limit before a slice, so the last slices may
    // overshoot it by less than one slice per worker.
    expect(r.progress.seedsExplored).toBeGreaterThanOrEqual(12);
    expect(r.progress.seedsExplored).toBeLessThan(12 + 2 * 3);
    expect(r.reason).toMatch(/with M01 and profile calm in \d+ seeds \(limit 12\)/);
  });

  it("stops within one slice when cancelled", async () => {
    const api = new FakeApi([]);
    const { engine } = await pool([api]);
    const ctrl = new AbortController();
    const p = engine.hunt({ mutation: "M01", profile: "swarm" }, (pr) => {
      if (pr.seedsExplored > 0) ctrl.abort();
    }, ctrl.signal);
    await expect(p).rejects.toBeInstanceOf(EngineError);
    const slices = api.slices.length;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(api.slices.length).toBe(slices);
  });

  it("fails a hunt with the simulator's error", async () => {
    const api = new FakeApi([]);
    api.failWith = "world: seed 3: sim: event limit reached";
    const { engine } = await pool([api]);
    await expect(engine.hunt({ mutation: "M01", profile: "swarm" }, () => undefined)).rejects.toThrow(/event limit reached/);
  });

  it("rejects pending requests when a worker fails and stops all workers on dispose", async () => {
    const { engine, ports } = await pool([new FakeApi([])]);
    const pending = engine.replay({ seed: 1n, profile: "calm", mutations: [] });
    ports[0]?.crash("out of memory");
    await expect(pending).rejects.toThrow("out of memory");
    engine.dispose();
    expect(ports[0]?.terminated).toBe(true);
  });
});

describe("SimWorkerHost", () => {
  it("refuses work before init", async () => {
    const posted: WorkerResponse[] = [];
    const host = new SimWorkerHost((m) => posted.push(m), () => Promise.resolve(new FakeApi([])), () => Promise.reject(new Error("unused")));
    await host.handle({ kind: "replay", id: 7, seed: "1", profile: "calm", mutations: "" });
    expect(posted).toEqual([{ id: 7, ok: false, error: "the simulator worker is not initialised" }]);
  });

  it("reports a load failure as the init reply", async () => {
    const posted: WorkerResponse[] = [];
    const host = new SimWorkerHost((m) => posted.push(m), () => Promise.reject(new Error("wasm_exec.js is not in this build")), () => Promise.reject(new Error("unused")));
    await host.handle({ kind: "init", id: 1, module: new WebAssembly.Module(EMPTY_WASM) });
    expect(posted).toEqual([{ id: 1, ok: false, error: "wasm_exec.js is not in this build" }]);
  });
});

describe("startWasmEngine", () => {
  /** Ports whose workers fetch sim.wasm with fetchFn, and the requests each was sent. */
  const ports = (fetchFn: (url: string) => Promise<Response>) => {
    const sent: WorkerRequest["kind"][][] = [];
    const create = () => {
      const p = new LocalPort(new FakeApi([]), fetchFn);
      const kinds: WorkerRequest["kind"][] = [];
      sent.push(kinds);
      const post = p.post.bind(p);
      p.post = (msg) => {
        kinds.push(msg.kind);
        post(msg);
      };
      return p;
    };
    return { create, sent };
  };

  it("compiles once, in the first worker, and initialises the others with its module, even when the server sends the wrong content type", async () => {
    const urls: string[] = [];
    const fetchFn = (url: string) => {
      urls.push(url);
      return Promise.resolve(new Response(EMPTY_WASM, { headers: { "content-type": "application/octet-stream" } }));
    };
    const { create, sent } = ports(fetchFn);
    const engine = await startWasmEngine({ wasmUrl: "/sim.wasm", workers: 3, createPort: create, stories: STORIES });
    expect(engine.capabilities.maxWorkers).toBe(3);
    // compileStreaming refuses the content type; the bytes are fetched again and compiled.
    expect(urls.length).toBeLessThanOrEqual(2);
    expect(new Set(urls)).toEqual(new Set(["/sim.wasm"]));
    expect(sent).toEqual([["compile"], ["init"], ["init"]]);
  });

  it("fails with the HTTP status when sim.wasm is missing, and stops the workers", async () => {
    const fetchFn = () => Promise.resolve(new Response("not found", { status: 404 }));
    const made: LocalPort[] = [];
    const create = () => {
      const p = new LocalPort(new FakeApi([]), fetchFn);
      made.push(p);
      return p;
    };
    await expect(startWasmEngine({ wasmUrl: "/sim.wasm", workers: 2, createPort: create, stories: STORIES })).rejects.toThrow("sim.wasm: HTTP 404");
    expect(made.map((p) => p.terminated)).toEqual([true, true]);
  });

  it("sizes the pool from the processor count, capped at four", () => {
    expect(poolSize(undefined)).toBe(1);
    expect(poolSize(2)).toBe(2);
    expect(poolSize(16)).toBe(4);
    expect(poolSize(0)).toBe(1);
  });
});
