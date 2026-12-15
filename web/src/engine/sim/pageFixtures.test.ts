import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { STORIES, storyUrl, type StoryInfo } from "../../fixtures/catalog.ts";
import { FixtureSimEngine, type FixtureSource } from "./fixtureEngine.ts";
import { PageFixtureSource, base64Bytes, carriedTraces, type CarriedBlock } from "./pageFixtures.ts";

function block(attrs: Record<string, string>, text: string | null): CarriedBlock {
  return { getAttribute: (name) => attrs[name] ?? null, textContent: text };
}

const first = STORIES[0];
if (first === undefined) throw new Error("no stories");

describe("carriedTraces", () => {
  it("reads each block's bytes by its story, ignoring white space", () => {
    const t = carriedTraces([block({ "data-story": "clean" }, " AQID\n/w== "), block({ "data-story": "bug" }, "")]);
    expect([...new Uint8Array(t.get("clean") ?? new ArrayBuffer(0))]).toEqual([1, 2, 3, 255]);
    expect(t.get("bug")?.byteLength).toBe(0);
  });

  it("leaves out a block without a story or with text that is not base64", () => {
    const t = carriedTraces([block({}, "AQID"), block({ "data-story": "" }, "AQID"), block({ "data-story": "clean" }, "not base64!")]);
    expect(t.size).toBe(0);
  });

  it("round-trips a recorded trace", async () => {
    const bytes = await readFile(fileURLToPath(storyUrl(first)));
    expect(new Uint8Array(base64Bytes(bytes.toString("base64")))).toEqual(new Uint8Array(bytes));
  });
});

describe("PageFixtureSource", () => {
  it("serves a carried story without loading it, and loads the others", async () => {
    const loaded: string[] = [];
    const inner: FixtureSource = {
      load: (s: StoryInfo) => {
        loaded.push(s.id);
        return Promise.resolve(new Uint8Array([9]).buffer);
      },
    };
    const carried = new Map([[first.id, new Uint8Array([7]).buffer]]);
    const e = new FixtureSimEngine({ source: new PageFixtureSource(inner, carried) });
    const r = await e.replay(first);
    expect([...new Uint8Array(r.trace)]).toEqual([7]);
    // The engine still loads every other story at once, each from the network.
    expect(loaded.sort()).toEqual(STORIES.slice(1).map((s) => s.id).sort());
    // Handing out the run does not give away the carried bytes.
    expect(carried.get(first.id)?.byteLength).toBe(1);
  });

  it("replays the carried story within the task that asked, so React's first render finds its run ready", async () => {
    const never: FixtureSource = { load: () => new Promise<ArrayBuffer>(() => undefined) };
    const bytes = await readFile(fileURLToPath(storyUrl(first)));
    const e = new FixtureSimEngine({ source: new PageFixtureSource(never, new Map([[first.id, new Uint8Array(bytes).buffer]])) });
    let done = false;
    void e.replay(first).then(() => { done = true; });
    await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
    expect(done).toBe(true);
  });
});
