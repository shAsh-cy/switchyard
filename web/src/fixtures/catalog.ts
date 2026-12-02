import type { MutationName, Profile } from "../engine/sim/params.ts";

/**
 * Curated stories served by FixtureSimEngine. The .bin files next to this
 * module are SYNTHETIC: web/scripts/gen-fixtures.ts scripts them event by
 * event to follow docs/PROTOCOL.md. They are not simulator output and will be
 * replaced by recorded traces once the simulator and its WebAssembly build
 * exist. Regenerate from web/ with
 * `node scripts/gen-fixtures.ts`.
 */
export interface StoryInfo {
  readonly id: "clean" | "timeout" | "m05";
  readonly title: string;
  readonly summary: string;
  readonly seed: bigint;
  readonly profile: Profile;
  readonly mutations: readonly MutationName[];
  /** The transaction the story is about. */
  readonly focusTxn: bigint;
  readonly file: string;
}

export const STORIES: readonly StoryInfo[] = [
  {
    id: "clean",
    title: "A clean payment",
    summary: "Reserve, credit, commit. 500.00 INR moves from bank1 to bank2 and the PSP reports COMPLETED.",
    seed: 1n,
    profile: "calm",
    mutations: [],
    focusTxn: 1n,
    file: "clean-payment.bin",
  },
  {
    id: "timeout",
    title: "A timeout that reverses",
    summary:
      "A partition swallows every Credit. The credit deadline fires, CreditCancel leaves a tombstone, the debit is voided, and the payment ends REVERSED.",
    seed: 2n,
    profile: "partitions",
    mutations: [],
    focusTxn: 1n,
    file: "timeout-reversal.bin",
  },
  {
    id: "m05",
    title: "A caught bug: M05",
    summary:
      "With M05 the beneficiary bank cancels without a tombstone. A delayed Credit lands after the debit was voided, and the I3 checker stops the run.",
    seed: 3n,
    profile: "swarm",
    mutations: ["M05"],
    focusTxn: 1n,
    file: "m05-late-credit.bin",
  },
];

export function storyUrl(story: StoryInfo): URL {
  switch (story.id) {
    case "clean":
      return new URL("./clean-payment.bin", import.meta.url);
    case "timeout":
      return new URL("./timeout-reversal.bin", import.meta.url);
    case "m05":
      return new URL("./m05-late-credit.bin", import.meta.url);
  }
}
