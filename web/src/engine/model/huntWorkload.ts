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
 * The workload in words, for example "up to 5 payment requests, 1 account
 * per bank, 2 banks, faults for 2 s". The count caps the client's requests,
 * not the payments: a request that reuses an idempotency key with a different
 * body is refused before it becomes a payment (the bug story's fifth request
 * is one), and a run that stops on a violation makes no further requests.
 */
export function describeWorkload(w: Workload): string {
  const n = (v: number, one: string, many: string) => `${String(v)} ${v === 1 ? one : many}`;
  // A no-break space keeps each number with its unit, so a line never ends between "2" and "s".
  const fault = w.faultPhaseMs % 1000 === 0 ? `${String(w.faultPhaseMs / 1000)}\u00a0s` : `${String(w.faultPhaseMs)}\u00a0ms`;
  return `up to ${n(w.payments, "payment request", "payment requests")}, ${n(w.accounts, "account", "accounts")} per bank, ${n(w.banks, "bank", "banks")}, faults for ${fault}`;
}
