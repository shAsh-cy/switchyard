import { MutationCount, MutationID } from "../../gen/constants.ts";

/**
 * Fault profiles accepted by the simulator (internal/sim Config.Profile).
 * tools/gents does not export them yet; this is the single TypeScript copy.
 */
export const PROFILES = ["swarm", "calm", "lossy", "partitions", "crashy", "clocks"] as const;
export type Profile = (typeof PROFILES)[number];

export const profileDescriptions: Record<Profile, string> = {
  swarm: "Faults chosen from the seed",
  calm: "No faults",
  lossy: "Dropped, duplicated, and delayed messages",
  partitions: "Network partitions between nodes",
  crashy: "Node crashes and restarts",
  clocks: "Clock skew, drift, and jumps",
};

export function isProfile(v: string): v is Profile {
  return (PROFILES as readonly string[]).includes(v);
}

/** Mutation names "M01".."M10" in id order, from the generated MutationID. */
export type MutationName = keyof typeof MutationID;
export const MUTATIONS = (Object.keys(MutationID) as MutationName[]).sort(
  (a, b) => MutationID[a] - MutationID[b],
);

if (MUTATIONS.length !== MutationCount) {
  throw new Error("generated MutationID and MutationCount disagree");
}

export function isMutationName(v: string): v is MutationName {
  return Object.hasOwn(MutationID, v);
}

/** mutation.Set.Bits(): bit n set means Mnn is enabled. */
export function mutationBits(names: readonly MutationName[]): bigint {
  return names.reduce((bits, n) => bits | (1n << BigInt(MutationID[n])), 0n);
}

export function mutationsFromBits(bits: bigint): MutationName[] {
  return MUTATIONS.filter((n) => (bits >> BigInt(MutationID[n])) & 1n);
}

export const MAX_SEED = 2n ** 64n - 1n;

/** Parses a decimal u64 seed. Returns null for anything else. */
export function parseSeed(text: string): bigint | null {
  const t = text.trim();
  if (!/^\d{1,20}$/.test(t)) {
    return null;
  }
  const v = BigInt(t);
  return v <= MAX_SEED ? v : null;
}
