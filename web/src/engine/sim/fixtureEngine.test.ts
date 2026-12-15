import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { STORIES, storyUrl, type StoryInfo } from "../../fixtures/catalog.ts";
import { EngineError, type HuntProgress } from "./engine.ts";
import { FixtureSimEngine, type FixtureSource } from "./fixtureEngine.ts";

class FileSource implements FixtureSource {
  loads = 0;
  async load(story: StoryInfo): Promise<ArrayBuffer> {
    this.loads++;
    return new Uint8Array(await readFile(fileURLToPath(storyUrl(story)))).buffer;
  }
}

function engine(source = new FileSource()) {
  let t = 0;
  return new FixtureSimEngine({ source, now: () => (t += 10) });
}

const bug = STORIES.find((s) => s.id === "bug");
if (bug === undefined) throw new Error("bug story missing");

describe("FixtureSimEngine", () => {
  it("replays a bundled seed and caches the bytes", async () => {
    const source = new FileSource();
    const e = engine(source);
    const clean = STORIES[0];
    if (clean === undefined) throw new Error("no stories");
    const a = await e.replay({ seed: clean.seed, profile: clean.profile, mutations: [] });
    const b = await e.replay({ seed: clean.seed, profile: clean.profile, mutations: [] });
    expect(a.focusTxn).toBe(clean.focusTxn);
    expect(new Uint8Array(a.trace)).toEqual(new Uint8Array(b.trace));
    expect(a.trace).not.toBe(b.trace);
    expect(source.loads).toBe(1);
  });

  it("knows which runs it bundles", () => {
    const e = engine();
    for (const s of STORIES) expect(e.bundles(s)).toBe(true);
    expect(e.bundles({ seed: 42n, profile: "lossy", mutations: [] })).toBe(false);
  });

  it("refuses a seed it does not bundle with a clear reason", async () => {
    await expect(engine().replay({ seed: 42n, profile: "lossy", mutations: [] })).rejects.toThrow(
      /Seed 42 with profile lossy and no mutation needs the WebAssembly simulator, which is not available/,
    );
  });

  it("reports a fixture-only status that does not change", () => {
    const e = engine();
    expect(e.status.get().state).toBe("fixture-only");
    expect(e.status.get()).toBe(e.status.get());
  });

  it("hunts the bug story's mutation to its bundled violating seed and reports progress", async () => {
    const seen: HuntProgress[] = [];
    const mutation = bug.mutations[0];
    if (mutation === undefined) throw new Error("bug story without a mutation");
    const r = await engine().hunt({ mutation, profile: bug.profile }, (p) => seen.push(p));
    expect(r.found).toBe(true);
    if (!r.found) return;
    expect(r.replay.request).toEqual({ seed: bug.seed, profile: bug.profile, mutations: bug.mutations, workload: bug.workload });
    expect(r.replay.focusTxn).toBe(bug.focusTxn);
    expect(r.progress.workers).toBe(1);
    expect(r.progress.seedsPerSecond).toBeGreaterThan(0);
    // The fixture engine walks the bundled stories with the hunted profile in
    // catalogue order: progress once before the walk, then after each story
    // up to and including the bug story.
    const before = STORIES.filter((s) => s.profile === bug.profile).findIndex((s) => s.id === "bug");
    expect(before).toBeGreaterThanOrEqual(0);
    expect(seen.map((p) => p.seedsExplored)).toEqual(Array.from({ length: before + 2 }, (_, i) => i));
  });

  it("reports that other mutations need the simulator", async () => {
    const r = await engine().hunt({ mutation: "M01", profile: "swarm" }, () => undefined);
    expect(r.found).toBe(false);
    if (r.found) return;
    const swarm = STORIES.filter((s) => s.profile === "swarm").length;
    expect(r.reason).toContain(`None of the ${swarm} bundled seeds runs M01 with profile swarm`);
  });

  it("stops a hunt when cancelled", async () => {
    const ctrl = new AbortController();
    const p = engine().hunt({ mutation: "M09", profile: "swarm" }, () => {
      ctrl.abort();
    }, ctrl.signal);
    await expect(p).rejects.toBeInstanceOf(EngineError);
  });
});
