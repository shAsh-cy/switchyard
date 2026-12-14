import {
  MUTATIONS,
  isMutationName,
  isProfile,
  parseSeed,
  type MutationName,
  type Profile,
} from "../sim/params.ts";

export const VIEWS = ["recorder", "hunt", "bugs", "sandbox", "how"] as const;
export type View = (typeof VIEWS)[number];

/** Everything a link reproduces. Absent run fields mean "the default story". */
export interface UrlState {
  readonly view: View;
  readonly seed: bigint | null;
  readonly profile: Profile | null;
  readonly mutations: readonly MutationName[];
  /** Playhead sequence number; null means "start playing from the beginning". */
  readonly at: number | null;
  readonly txn: bigint | null;
  /**
   * Workload of the run: payments, accounts per bank, banks, and the length
   * of the fault phase in milliseconds. Null means the simulator's default.
   * A bundled story replays only with its own workload. Carried in links,
   * and passed to the engine when a link carries all four (requestOf).
   */
  readonly payments: number | null;
  readonly accounts: number | null;
  readonly banks: number | null;
  readonly faultPhaseMs: number | null;
}

export const defaultUrlState: UrlState = {
  view: "recorder",
  seed: null,
  profile: null,
  mutations: [],
  at: null,
  txn: null,
  payments: null,
  accounts: null,
  banks: null,
  faultPhaseMs: null,
};

/** The largest workload count a link may carry. */
export const MAX_WORKLOAD = 1_000_000;
/** The longest fault phase a link may carry: one day. */
export const MAX_FAULT_PHASE_MS = 86_400_000;

const WORKLOAD_KEYS = ["payments", "accounts", "banks", "faultPhaseMs"] as const;

function parseCount(v: string | null): number | null {
  const n = parseNonNegativeInt(v);
  return n !== null && n >= 1 && n <= MAX_WORKLOAD ? n : null;
}

function parsePhase(v: string | null): number | null {
  const n = parseNonNegativeInt(v);
  return n !== null && n <= MAX_FAULT_PHASE_MS ? n : null;
}

function isView(v: string): v is View {
  return (VIEWS as readonly string[]).includes(v);
}

function parseNonNegativeInt(v: string | null): number | null {
  if (v === null || !/^\d{1,15}$/.test(v)) return null;
  return Number(v);
}

/** Parses a query string. Invalid values fall back to defaults, never throw. */
export function parseUrlState(search: string): UrlState {
  const q = new URLSearchParams(search);
  const view = q.get("view") ?? "";
  const profile = q.get("profile") ?? "";
  const seed = q.get("seed");
  const txn = q.get("txn");
  const mutations = (q.get("mut") ?? "")
    .split(",")
    .map((m) => m.trim().toUpperCase())
    .filter(isMutationName);
  return {
    view: isView(view) ? view : "recorder",
    seed: seed === null ? null : parseSeed(seed),
    profile: isProfile(profile) ? profile : null,
    mutations: MUTATIONS.filter((m) => mutations.includes(m)),
    at: parseNonNegativeInt(q.get("at")),
    txn: txn === null ? null : parseSeed(txn),
    payments: parseCount(q.get("payments")),
    accounts: parseCount(q.get("accounts")),
    banks: parseCount(q.get("banks")),
    faultPhaseMs: parsePhase(q.get("faultPhaseMs")),
  };
}

/** Formats a canonical query string (leading "?", or "" when all defaults). */
export function formatUrlState(s: UrlState): string {
  const q = new URLSearchParams();
  if (s.view !== "recorder") q.set("view", s.view);
  if (s.seed !== null) q.set("seed", s.seed.toString());
  if (s.profile !== null) q.set("profile", s.profile);
  if (s.mutations.length > 0) q.set("mut", MUTATIONS.filter((m) => s.mutations.includes(m)).join(","));
  if (s.at !== null) q.set("at", String(s.at));
  if (s.txn !== null) q.set("txn", s.txn.toString());
  for (const key of WORKLOAD_KEYS) {
    const n = s[key];
    if (n !== null) q.set(key, String(n));
  }
  const text = q.toString().replaceAll("%2C", ",");
  return text === "" ? "" : `?${text}`;
}

/** Abstraction over window.location and history, for tests. */
export interface UrlStore {
  read(): UrlState;
  /** Replaces the current entry (scrubbing) or pushes a new one (navigation). */
  write(s: UrlState, mode: "replace" | "push"): void;
  /** Absolute URL for sharing. */
  href(s: UrlState): string;
  subscribe(listener: (s: UrlState) => void): () => void;
}

export class BrowserUrlStore implements UrlStore {
  read(): UrlState {
    return parseUrlState(window.location.search);
  }

  write(s: UrlState, mode: "replace" | "push"): void {
    const url = `${window.location.pathname}${formatUrlState(s)}${window.location.hash}`;
    if (url === `${window.location.pathname}${window.location.search}${window.location.hash}`) return;
    if (mode === "push") window.history.pushState(null, "", url);
    else window.history.replaceState(null, "", url);
  }

  href(s: UrlState): string {
    return `${window.location.origin}${window.location.pathname}${formatUrlState(s)}`;
  }

  subscribe(listener: (s: UrlState) => void): () => void {
    const onPop = () => {
      listener(this.read());
    };
    window.addEventListener("popstate", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
    };
  }
}
