import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { STORIES, storyUrl, type StoryInfo } from "../../fixtures/catalog.ts";
import { SwitchState } from "../../gen/constants.ts";
import { withoutCode } from "../model/mutationFacets.ts";
import { transitionKey } from "../model/transitionStories.ts";
import { EngineError } from "../sim/engine.ts";
import { FixtureSimEngine } from "../sim/fixtureEngine.ts";
import { HowSession } from "./howSession.ts";

function engine(fail = false) {
  let loads = 0;
  const e = new FixtureSimEngine({
    source: {
      async load(story: StoryInfo) {
        loads++;
        if (fail) throw new EngineError("load-failed", "offline");
        return new Uint8Array(await readFile(fileURLToPath(storyUrl(story)))).buffer;
      },
    },
  });
  return { e, loads: () => loads };
}

describe("HowSession", () => {
  it("loads the transitions' stories and the legend once, from one load of the bundled traces", async () => {
    const x = engine();
    const how = new HowSession(x.e);
    expect(how.transitions.get()).toBeNull();
    expect(how.legend.view.get().kind).toBe("loading");
    await how.load();
    const map = how.transitions.get();
    expect(map?.get(transitionKey(SwitchState.SwitchInitiated, SwitchState.SwitchDebitReserved))?.story.id).toBe("clean");
    expect(how.legend.view.get().kind).toBe("ready");
    expect(x.loads()).toBe(STORIES.length);
    await how.load();
    expect(how.transitions.get()).toBe(map);
    expect(x.loads()).toBe(STORIES.length);
  });

  it("starts again after an aborted load", async () => {
    const how = new HowSession(engine().e);
    const abort = new AbortController();
    abort.abort();
    await how.load(abort.signal);
    expect(how.transitions.get()).toBeNull();
    await how.load();
    expect(how.transitions.get()?.size).toBeGreaterThan(0);
  });

  it("reports no stories, and the legend its error, when the traces do not load", async () => {
    const how = new HowSession(engine(true).e);
    await how.load();
    expect(how.transitions.get()?.size).toBe(0);
    expect(how.legend.view.get()).toMatchObject({ kind: "error" });
  });
});

describe("withoutCode", () => {
  it("drops an invariant's code from its name", () => {
    expect(withoutCode("I8 Credit after void")).toBe("Credit after void");
    expect(withoutCode("Credit after void")).toBe("Credit after void");
  });
});
