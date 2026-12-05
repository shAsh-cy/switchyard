import type { StoryInfo, Workload } from "../../fixtures/catalog.ts";

/**
 * The workload a hunt for a mutation and profile runs with: the one the
 * bundled story of that mutation and profile was recorded with, so a hunt
 * finds the bundled run, or null for the simulator's default.
 */
export function huntWorkload(stories: readonly StoryInfo[], mutation: string, profile: string): { readonly workload: Workload; readonly story: StoryInfo } | null {
  const story = stories.find((s) => s.profile === profile && s.mutations.length === 1 && s.mutations[0] === mutation);
  return story === undefined ? null : { workload: story.workload, story };
}

/**
 * The workload in words, for example "5 payments requested, 1 account per
 * bank, 2 banks, faults for 2 s". The count is what the client requests; a
 * run can record fewer, which the recorder counts from the trace.
 */
export function describeWorkload(w: Workload): string {
  const n = (v: number, one: string, many: string) => `${String(v)} ${v === 1 ? one : many}`;
  const fault = w.faultPhaseMs % 1000 === 0 ? `${String(w.faultPhaseMs / 1000)} s` : `${String(w.faultPhaseMs)} ms`;
  return `${n(w.payments, "payment", "payments")} requested, ${n(w.accounts, "account", "accounts")} per bank, ${n(w.banks, "bank", "banks")}, faults for ${fault}`;
}
