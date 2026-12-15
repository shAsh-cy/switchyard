import { describe, expect, it } from "vitest";
import { STORIES, type StoryId, type StoryInfo } from "../../fixtures/catalog.ts";
import { withoutBugs } from "../url/runs.ts";
import { bugName, bugStory, pairingOf, storyOf, summaryOf } from "./stories.ts";

function story(id: StoryId): StoryInfo {
  const s = STORIES.find((x) => x.id === id);
  if (s === undefined) throw new Error(id);
  return s;
}
const bug = story("bug");
const clean = story("clean");

describe("the bundled stories", () => {
  it("finds the story a request replays, and none for another run", () => {
    expect(storyOf(STORIES, { seed: clean.seed, profile: clean.profile, mutations: [], workload: clean.workload })).toBe(clean);
    expect(storyOf(STORIES, { seed: 999n, profile: "calm", mutations: [] })).toBeNull();
    expect(storyOf(STORIES, null)).toBeNull();
  });

  it("finds the story whose recorded run ends in a caught bug", () => {
    expect(bugStory(STORIES)).toBe(bug);
    expect(bugStory([clean])).toBeNull();
  });

  it("pairs the bug story with its run without the bug, each way", () => {
    const withBug = pairingOf(STORIES, bug);
    expect(withBug).toMatchObject({ story: bug, withBug: true });
    expect(withBug?.other).toEqual(withoutBugs(bug));
    const without = pairingOf(STORIES, withoutBugs(bug));
    expect(without).toMatchObject({ story: bug, withBug: false, other: bug });
    expect(without?.bug).toBe(withBug?.bug);
  });

  it("pairs nothing else: a clean story, a run without a workload, or no run", () => {
    expect(pairingOf(STORIES, clean)).toBeNull();
    expect(pairingOf(STORIES, { seed: bug.seed, profile: bug.profile, mutations: [] })).toBeNull();
    expect(pairingOf(STORIES, null)).toBeNull();
  });

  it("names a story's bug by id and title, or by id alone without a title", () => {
    expect(bugName(bug)).toBe("M05, cancel without tombstone");
    expect(bugName({ ...bug, mutations: ["M99" as never] })).toBe("M99");
  });

  it("groups the amounts in a story's summary", () => {
    expect(summaryOf(bug)).toMatch(/\d,\d{3}\.23 INR/);
    expect(summaryOf(bug)).not.toContain("105312.23");
    expect(summaryOf(null)).toBeNull();
  });
});
