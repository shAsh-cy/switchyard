import { describe, expect, it } from "vitest";
import { STORIES } from "../../fixtures/catalog.ts";
import type { EngineStatus, HuntRequest, ReplayRequest, SimEngine } from "./engine.ts";
import { FallbackSimEngine } from "./fallbackEngine.ts";
import { FixtureSimEngine } from "./fixtureEngine.ts";
import { Store } from "../session/store.ts";

const fixtures = () =>
  new FixtureSimEngine({ source: { load: () => Promise.resolve(new Uint8Array([9]).buffer) } });

/** A primary engine that answers every replay with one byte and records requests. */
class StubEngine implements SimEngine {
  readonly capabilities = { kind: "wasm", anySeed: true, maxWorkers: 4 } as const;
  readonly replays: ReplayRequest[] = [];
  readonly hunts: HuntRequest[] = [];
  readonly status = new Store<EngineStatus>({ state: "ready", detail: "stub" });
  stories() {
    return STORIES;
  }
  replay(req: ReplayRequest) {
    this.replays.push(req);
    return Promise.resolve({ request: req, trace: new Uint8Array([7]).buffer, focusTxn: null });
  }
  hunt(req: HuntRequest) {
    this.hunts.push(req);
    return Promise.resolve({ found: false as const, progress: { seedsExplored: 0, seedsPerSecond: 0, workers: 4, elapsedMs: 0 }, reason: "stub" });
  }
}

const clean = STORIES[0];
if (clean === undefined) throw new Error("no stories");
const other: ReplayRequest = { seed: 42n, profile: "lossy", mutations: [] };

describe("FallbackSimEngine", () => {
  it("serves bundled runs from the fixtures without starting the simulator", async () => {
    let starts = 0;
    const e = new FallbackSimEngine({ fixtures: fixtures(), primary: () => { starts++; return Promise.resolve(new StubEngine()); } });
    const r = await e.replay(clean);
    expect(new Uint8Array(r.trace)).toEqual(new Uint8Array([9]));
    expect(starts).toBe(0);
    expect(e.status.get()).toEqual({ state: "loading" });
    expect(e.capabilities.kind).toBe("fixture");
  });

  it("starts the simulator once for other seeds and hunts, and reports it ready", async () => {
    let starts = 0;
    const stub = new StubEngine();
    const e = new FallbackSimEngine({ fixtures: fixtures(), primary: () => { starts++; return Promise.resolve(stub); } });
    let changes = 0;
    e.status.subscribe(() => changes++);
    const r = await e.replay(other);
    expect(new Uint8Array(r.trace)).toEqual(new Uint8Array([7]));
    await e.hunt({ mutation: "M09", profile: "swarm" }, () => undefined);
    expect(starts).toBe(1);
    expect(stub.replays).toEqual([other]);
    expect(stub.hunts).toHaveLength(1);
    expect(e.status.get()).toEqual({ state: "ready", detail: "stub" });
    expect(e.capabilities.kind).toBe("wasm");
    expect(changes).toBe(1);
  });

  it("reports a failed start and falls back to the fixtures", async () => {
    const e = new FallbackSimEngine({ fixtures: fixtures(), primary: () => Promise.reject(new Error("CompileError: bad magic")) });
    await expect(e.replay(other)).rejects.toThrow(/needs the WebAssembly simulator, which is not available/);
    expect(e.status.get()).toEqual({ state: "wasm-failed", error: "CompileError: bad magic" });
    expect(e.capabilities.kind).toBe("fixture");
    expect(await e.start()).toBeNull();
  });

  it("loads every bundled story when it starts the simulator, so a run linked by URL leaves none to fetch later", async () => {
    let loads = 0;
    const f = new FixtureSimEngine({ source: { load: () => { loads++; return Promise.resolve(new Uint8Array([9]).buffer); } } });
    const e = new FallbackSimEngine({ fixtures: f, primary: () => Promise.resolve(new StubEngine()) });
    await e.start();
    expect(loads).toBe(STORIES.length);
    for (const s of STORIES) await e.replay(s);
    await e.start();
    expect(loads).toBe(STORIES.length);
  });
});
