import { describe, expect, it } from "vitest";
import { STORIES } from "../../fixtures/catalog.ts";
import { sameRequest } from "../sim/engine.ts";
import { requestOf, withoutBugs } from "./runs.ts";
import { defaultUrlState, formatUrlState, parseUrlState } from "./urlState.ts";

describe("the run a link names", () => {
  it("names no run without a seed and a profile", () => {
    expect(requestOf(defaultUrlState)).toBeNull();
    expect(requestOf({ ...defaultUrlState, seed: 3n })).toBeNull();
  });

  it("carries the workload only when the link carries all of it", () => {
    const base = { ...defaultUrlState, seed: 7n, profile: "calm" as const, mutations: ["M05" as const] };
    expect(requestOf(base)).toEqual({ seed: 7n, profile: "calm", mutations: ["M05"] });
    expect(requestOf({ ...base, payments: 5 })).toEqual({ seed: 7n, profile: "calm", mutations: ["M05"] });
    expect(requestOf({ ...base, payments: 5, accounts: 1, banks: 2, faultPhaseMs: 2000 })?.workload).toEqual({ payments: 5, accounts: 1, banks: 2, faultPhaseMs: 2000 });
  });

  it("names the bug story without its bug: same seed, profile, and workload, no mutation, through a link", () => {
    const bug = STORIES.find((s) => s.mutations.length > 0);
    if (bug === undefined) throw new Error("no story with a bug");
    const clean = withoutBugs(bug);
    expect(clean).toMatchObject({ seed: bug.seed, profile: bug.profile, mutations: [], workload: bug.workload });
    expect(sameRequest(clean, bug)).toBe(false);
    // The link to it reproduces it on reload, workload and all.
    const link = formatUrlState({
      ...defaultUrlState,
      seed: clean.seed,
      profile: clean.profile,
      mutations: clean.mutations,
      txn: bug.focusTxn,
      payments: bug.workload.payments,
      accounts: bug.workload.accounts,
      banks: bug.workload.banks,
      faultPhaseMs: bug.workload.faultPhaseMs,
    });
    const route = parseUrlState(link);
    expect(requestOf(route)).toEqual(clean);
    expect(route.txn).toBe(bug.focusTxn);
  });
});
