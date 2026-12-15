import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { STORIES, storyUrl, type StoryId, type StoryInfo } from "../../fixtures/catalog.ts";
import type { FrameScheduler } from "../playback/controller.ts";
import { RecorderSession } from "../session/recorderSession.ts";
import { FixtureSimEngine } from "../sim/fixtureEngine.ts";
import { sameRequest } from "../sim/engine.ts";
import { AppNavigator } from "./navigator.ts";
import { RouteSync } from "./routeSync.ts";
import { recorderRoute, requestOf, routeOf } from "./runs.ts";
import { defaultUrlState, type UrlState, type UrlStore } from "./urlState.ts";

const source = {
  async load(story: StoryInfo) {
    return new Uint8Array(await readFile(fileURLToPath(storyUrl(story)))).buffer;
  },
};
function story(id: StoryId): StoryInfo {
  const s = STORIES.find((x) => x.id === id);
  if (s === undefined) throw new Error(id);
  return s;
}
const noFrames: FrameScheduler = { request: () => 1, cancel: () => undefined };

/** The address bar and its history, as a list of entries. */
class MemoryUrlStore implements UrlStore {
  entries: UrlState[];
  at = 0;
  private listener: ((s: UrlState) => void) | null = null;
  constructor(first: UrlState) {
    this.entries = [first];
  }
  read(): UrlState {
    return this.entries[this.at] ?? defaultUrlState;
  }
  write(s: UrlState, mode: "replace" | "push"): void {
    if (mode === "push") {
      this.entries = [...this.entries.slice(0, this.at + 1), s];
      this.at++;
    } else this.entries[this.at] = s;
  }
  href(): string {
    return "";
  }
  subscribe(listener: (s: UrlState) => void): () => void {
    this.listener = listener;
    return () => {
      this.listener = null;
    };
  }
  /** The browser's back or forward button. */
  go(delta: number): void {
    this.at += delta;
    this.listener?.(this.read());
  }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
}

function setup(first: UrlState = defaultUrlState) {
  const url = new MemoryUrlStore(first);
  const nav = new AppNavigator(url);
  const recorder = new RecorderSession(new FixtureSimEngine({ source }), noFrames);
  const sync = new RouteSync(nav, recorder, { fallback: story("clean"), reduced: () => true });
  return { url, nav, recorder, sync };
}

const linkTo = (s: StoryInfo, at: number | null = null): UrlState => ({ ...defaultUrlState, ...recorderRoute(s, at, s.focusTxn) });

describe("RouteSync", () => {
  it("opens the run a link names at its playhead, and the first story without one", async () => {
    const timeout = story("timeout");
    const linked = setup(linkTo(timeout, 12));
    await linked.sync.start();
    expect(sameRequest(linked.recorder.request ?? story("clean"), timeout)).toBe(true);
    expect(linked.recorder.cursor.get()).toMatchObject({ seq: 12, selectedTxn: timeout.focusTxn });

    const bare = setup();
    await bare.sync.start();
    expect(sameRequest(bare.recorder.run?.request ?? timeout, story("clean"))).toBe(true);
  });

  it("mirrors the paused frame into the address bar, replacing the entry, with the run's workload", async () => {
    const { url, recorder, sync } = setup();
    await sync.start();
    const run = recorder.run;
    if (run === null) throw new Error("not loaded");
    run.controller.seek(7);
    expect(url.entries).toHaveLength(1);
    expect(url.read()).toMatchObject({ view: "recorder", at: 7, ...routeOf(story("clean")) });
    expect(sameRequest(requestOf(url.read()) ?? story("timeout"), story("clean"))).toBe(true);
    run.controller.play();
    run.controller.seek(9);
    expect(url.read().at).toBe(9);
  });

  it("writes the frame of a run another view showed once the route reaches the recorder", async () => {
    const { url, nav, recorder, sync } = setup();
    await sync.start();
    const bug = story("bug");
    nav.go({ view: "hunt" });
    await recorder.load(bug, { atFirstViolation: true });
    const at = recorder.cursor.get().seq;
    expect(url.read().view).toBe("hunt");
    nav.go({ ...recorderRoute(bug, null, null) }, "push");
    await settle();
    expect(url.read()).toMatchObject({ view: "recorder", at, ...routeOf(bug) });
    const entries = url.entries.length;
    nav.go({ view: "recorder" }, "replace");
    await settle();
    expect(url.entries).toHaveLength(entries);
    expect(url.read().at).toBe(at);
  });

  it("loads the run of an entry the reader goes back or forward to", async () => {
    const { url, nav, recorder, sync } = setup(linkTo(story("clean")));
    await sync.start();
    const timeout = story("timeout");
    void recorder.load(timeout);
    nav.go(recorderRoute(timeout, null, timeout.focusTxn), "push");
    await settle();
    expect(sameRequest(recorder.run?.request ?? story("clean"), timeout)).toBe(true);
    url.go(-1);
    await settle();
    expect(sameRequest(recorder.request ?? timeout, story("clean"))).toBe(true);
    // The back entry keeps its run: the mirror never rewrote it with the other one.
    expect(sameRequest(requestOf(url.entries[1] ?? defaultUrlState) ?? story("clean"), timeout)).toBe(true);
    url.go(1);
    await settle();
    expect(sameRequest(recorder.request ?? story("clean"), timeout)).toBe(true);
  });

  it("keeps the run shown for a route that names none, and ignores other views", async () => {
    const { nav, recorder, sync } = setup(linkTo(story("timeout")));
    await sync.start();
    const shown = recorder.run;
    nav.go({ view: "hunt", seed: null, profile: null });
    nav.go({ view: "recorder" });
    await settle();
    expect(recorder.run).toBe(shown);
    nav.go({ ...recorderRoute(story("clean"), null, null), view: "how" });
    await settle();
    expect(recorder.run).toBe(shown);
    sync.stop();
    nav.go(recorderRoute(story("clean"), null, null));
    await settle();
    expect(recorder.run).toBe(shown);
  });

  it("opens a first visit's story playing, or at the violation under reduced motion, and a later visit's paused on its first step", async () => {
    const bug = story("bug");
    const first = setup(linkTo(bug));
    await first.sync.start();
    const v = first.recorder.run?.index.violations[0];
    expect(first.recorder.cursor.get()).toMatchObject({ seq: v, frozenOn: v });
    expect(first.recorder.frozen.get()?.seq).toBe(v);

    const playing = setup(linkTo(bug));
    await new RouteSync(playing.nav, playing.recorder, { fallback: null, reduced: () => false }).start();
    expect(playing.recorder.cursor.get().playing).toBe(true);

    const later = setup(linkTo(bug));
    await new RouteSync(later.nav, later.recorder, { fallback: null, reduced: () => false, laterVisit: true }).start();
    expect(later.recorder.cursor.get()).toMatchObject({ seq: later.recorder.run?.models.of(bug.focusTxn)?.steps[0], playing: false });
  });

  it("opens nothing without a run named or a fallback, then the run a route names", async () => {
    const { nav, recorder } = setup({ ...defaultUrlState, view: "hunt" });
    const sync = new RouteSync(nav, recorder, { fallback: null, reduced: () => false });
    await sync.start();
    expect(recorder.request).toBeNull();
    nav.go(recorderRoute(story("clean"), 5, null));
    await settle();
    expect(sameRequest(recorder.request ?? story("timeout"), story("clean"))).toBe(true);
  });
});
