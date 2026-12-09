import { mutationTable } from "../engine/model/mutationTable.ts";
import { isMutationName, isProfile, type MutationName, type Profile } from "../engine/sim/params.ts";
import manifest from "./stories.json";

/**
 * Curated stories: real traces recorded from the Go simulator by
 * scripts/record-fixtures.sh, which also writes stories.json with each
 * run's seed, focus transaction, event count, state hash, and trace SHA-256
 * as the CLI reported them. Re-record with `npm run gen:fixtures` in web/.
 */
export interface StoryInfo {
  readonly id: StoryId;
  readonly title: string;
  readonly summary: string;
  readonly seed: bigint;
  readonly profile: Profile;
  readonly mutations: readonly MutationName[];
  /** The transaction the story is about. */
  readonly focusTxn: bigint;
  /**
   * The workload the story was recorded with. Replaying the seed reproduces
   * the bundled trace only with these settings.
   */
  readonly workload: Workload;
  readonly file: string;
  /** What the CLI reported for the recorded run. */
  readonly recorded: RecordedRun;
}

/** Simulator workload settings, as `switchyard-sim run --json` reports them. */
export interface Workload {
  readonly payments: number;
  readonly accounts: number;
  readonly banks: number;
  readonly faultPhaseMs: number;
}

export type StoryId = "clean" | "timeout" | "already-credited" | "recovery" | "bug";

export interface RecordedRun {
  readonly events: number;
  readonly stateHash: string;
  readonly traceSha256: string;
  readonly violation: { readonly invariantId: number; readonly detail: string; readonly seq: number } | null;
}

interface ManifestEntry {
  readonly id: string;
  readonly file: string;
  readonly seed: string;
  readonly profile: string;
  readonly mutations: readonly string[];
  readonly focusTxn: string;
  readonly workload: Workload;
  readonly events: number;
  readonly stateHash: string;
  readonly traceSha256: string;
  readonly violation: { readonly invariantId: number; readonly detail: string; readonly seq: number } | null;
}

function isStoryId(v: string): v is StoryId {
  return v === "clean" || v === "timeout" || v === "already-credited" || v === "recovery" || v === "bug";
}

/** Short names of caught bugs for the story chip, which must fit a 390 px phone's strip whole. */
const SHORT_BUG: Partial<Record<MutationName, string>> = {
  M05: "a late Credit creates money",
};

function texts(id: StoryId, e: ManifestEntry, mutations: readonly MutationName[]): { title: string; summary: string } {
  switch (id) {
    case "clean":
      return {
        title: "A clean payment",
        summary: `Reserve, credit, commit. Txn ${e.focusTxn} moves money between the two banks with no lost, duplicated, or reordered message, and the PSP reports COMPLETED.`,
      };
    case "timeout":
      return {
        title: "A Credit that never arrives",
        summary: `The Credit for txn ${e.focusTxn} is lost before it reaches the payee bank. The switch's credit deadline fires and it cancels the credit; the bank confirms nothing was applied, the debit is voided, and the PSP reports REVERSED.`,
      };
    case "already-credited":
      return {
        title: "A Credit applied, its reply lost",
        summary: `The payee bank applies the Credit for txn ${e.focusTxn}, but its replies are lost. The credit deadline fires and the switch cancels; the bank answers ALREADY_CREDITED, so the switch commits the debit and the PSP reports COMPLETED.`,
      };
    case "recovery":
      return {
        title: "A crash between commit and send",
        summary: `The switch commits a step of txn ${e.focusTxn} and crashes before sending the message. On restart it recovers the message from its outbox and sends it, and the payment completes.`,
      };
    case "bug": {
      const name = mutations.join(", ");
      const row = mutationTable.mutations.find((m) => m.id === mutations[0]);
      const what = row === undefined ? "" : `${row.title}. `;
      // The chip names the bug in words, not its mutation id (design review 10, finding 30): a short form where the
      // mutation's title would not fit a phone's story strip, else its title.
      const short = mutations[0] === undefined ? undefined : SHORT_BUG[mutations[0]];
      const plain = short ?? (row === undefined ? name : `${row.title.charAt(0).toLowerCase()}${row.title.slice(1)}`);
      return {
        title: `A caught bug: ${plain}`,
        summary: `With ${name} injected: ${what}The invariant checker stops the run: ${e.violation?.detail ?? "no violation recorded"}.`,
      };
    }
  }
}

function story(e: ManifestEntry): StoryInfo {
  const mutations = e.mutations.filter(isMutationName);
  if (!isStoryId(e.id) || !isProfile(e.profile) || mutations.length !== e.mutations.length) {
    throw new Error(`stories.json: invalid entry ${e.id}`);
  }
  return {
    id: e.id,
    ...texts(e.id, e, mutations),
    seed: BigInt(e.seed),
    profile: e.profile,
    mutations,
    focusTxn: BigInt(e.focusTxn),
    workload: e.workload,
    file: e.file,
    recorded: { events: e.events, stateHash: e.stateHash, traceSha256: e.traceSha256, violation: e.violation },
  };
}

export const STORIES: readonly StoryInfo[] = (manifest.stories as readonly ManifestEntry[]).map(story);

export function storyUrl(story: StoryInfo): URL {
  switch (story.id) {
    case "clean":
      return new URL("./clean.bin", import.meta.url);
    case "timeout":
      return new URL("./timeout.bin", import.meta.url);
    case "already-credited":
      return new URL("./already-credited.bin", import.meta.url);
    case "recovery":
      return new URL("./recovery.bin", import.meta.url);
    case "bug":
      return new URL("./bug.bin", import.meta.url);
  }
}
