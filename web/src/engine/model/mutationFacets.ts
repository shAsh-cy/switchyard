import type { MutationRow, MutationTable } from "./mutationTable.ts";

/** Where an injected bug lives, by the source file its diff changes. */
export type Actor = "bank" | "switch" | "psp" | "group commit" | "simulator storage" | "other";
export const ACTORS: readonly Actor[] = ["bank", "switch", "psp", "group commit", "simulator storage", "other"];

const actorDirs: readonly (readonly [RegExp, Actor])[] = [
  [/^internal\/core\/bank\//, "bank"],
  [/^internal\/core\/switching\//, "switch"],
  [/^internal\/core\/psp\//, "psp"],
  // Shared by the runtime and the simulator: it commits every node's write batches.
  [/^internal\/groupcommit\//, "group commit"],
  [/^internal\/(sim|memstore)\//, "simulator storage"],
];

/** The files a diff changes, from its "+++ b/<path>" lines. */
export function diffFiles(diff: string): string[] {
  const files: string[] = [];
  for (const line of diff.split("\n")) {
    const m = /^\+\+\+ b\/(\S+)/.exec(line);
    if (m?.[1] !== undefined && !files.includes(m[1])) files.push(m[1]);
  }
  return files;
}

/** The actor whose code a mutation changes, from the first file of its diff. */
export function actorOf(row: MutationRow): Actor {
  const file = diffFiles(row.diff)[0] ?? "";
  return actorDirs.find(([re]) => re.test(file))?.[1] ?? "other";
}

/** A duration in milliseconds as the gallery shows it. A median that rounds to 0 ms is "under 1 ms", never "0 ms". */
export function formatMs(ms: number | null): string {
  if (ms === null) return "none detected";
  if (ms < 1) return "under 1 ms";
  if (ms < 10_000) return `${ms.toLocaleString("en-US")} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

const invNumber = (code: string) => Number(code.replace(/^I/, ""));

/** An invariant's name without its code: "I8 Credit after void" is "Credit after void". */
export function withoutCode(name: string): string {
  return name.replace(/^I\d+\s*/, "");
}

/** Invariant codes in numeric order ("I2" before "I10"). */
export function byInvariant(a: string, b: string): number {
  return invNumber(a) - invNumber(b);
}

export interface FiredCount {
  readonly code: string;
  readonly count: number;
  /** The invariant is one the mutation is expected to break. */
  readonly expected: boolean;
}

/** The invariants that fired first in the detecting searches, with counts, in invariant order. */
export function firedCounts(row: MutationRow): FiredCount[] {
  return Object.entries(row.fired)
    .filter((e): e is [string, number] => e[1] !== undefined && e[1] > 0)
    .sort((a, b) => byInvariant(a[0], b[0]))
    .map(([code, count]) => ({ code, count, expected: row.expected.includes(code) }));
}

/**
 * The expected invariants that never fired first in a detected mutation:
 * the bug was caught, but not by the check it was expected to break.
 * Empty for an undetected mutation, which says so on its own.
 */
export function neverFired(row: MutationRow): string[] {
  if (row.detected === 0) return [];
  return row.expected.filter((c) => (row.fired[c] ?? 0) === 0).sort(byInvariant);
}

/** Every invariant code named by the table, expected or fired, in order. */
export function tableInvariants(t: MutationTable): string[] {
  const set = new Set<string>();
  for (const m of t.mutations) {
    for (const c of m.expected) set.add(c);
    for (const f of firedCounts(m)) set.add(f.code);
  }
  return [...set].sort(byInvariant);
}

/** What the table records about how a mutation shows, or null when it records nothing. */
export function mutationNotes(row: MutationRow): string | null {
  const notes = (row as { readonly notes?: unknown }).notes;
  return typeof notes === "string" && notes.trim() !== "" ? notes.trim() : null;
}

/**
 * The decision record that keeps an equivalent mutation, one whose change no
 * observable behaviour shows, so no invariant can catch it: the ADR its notes
 * name ("this is an equivalent mutation, kept and documented in ADR 0017"),
 * or null for any other mutation.
 */
export function equivalentAdr(row: MutationRow): string | null {
  const notes = mutationNotes(row);
  if (notes === null) return null;
  return /equivalent mutation\b[^.]*?\bADR (\d{4})/i.exec(notes)?.[1] ?? null;
}

/**
 * How the views name an equivalent mutation in place of the invariants it
 * should break: the one wording of its row, its
 * detail panel, and the hunt page.
 */
export function equivalentText(adr: string): string {
  return `Equivalent mutation (ADR ${adr}): it changes no message or posting, so no invariant can detect it`;
}

/** A measured mutation that no search detected. */
export function undetected(t: MutationTable, row: MutationRow): boolean {
  return t.measured && row.detected === 0;
}

/**
 * Why a mutation went undetected: the explanation the table records for it
 * ("notes", from `make mutation-table`), or else what the measurement itself
 * shows.
 */
export function undetectedReason(t: MutationTable, row: MutationRow): string {
  const notes = mutationNotes(row);
  if (notes !== null) return notes;
  const expected = row.expected.join(", ");
  return `No invariant fired in ${String(row.searches)} searches of up to ${t.max_seeds.toLocaleString("en-US")} seeds each; ${expected} ${row.expected.length === 1 ? "was" : "were"} expected to.`;
}

/** A piece of explanation text: plain, or a reference to an architecture decision record. */
export type ReasonPart = { readonly text: string; readonly adr?: undefined } | { readonly text: string; readonly adr: string };

/** Splits text at every "ADR nnnn" so the view can link each decision record. */
export function reasonParts(text: string): ReasonPart[] {
  const parts: ReasonPart[] = [];
  let last = 0;
  for (const m of text.matchAll(/ADR (\d{4})/g)) {
    const at = m.index;
    const id = m[1];
    if (id === undefined) continue;
    if (at > last) parts.push({ text: text.slice(last, at) });
    parts.push({ text: m[0], adr: id });
    last = at + m[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}

export interface GalleryFilter {
  readonly actor: Actor | null;
  /** An invariant code; a row matches when it is expected or fired. */
  readonly invariant: string | null;
}

export function matches(row: MutationRow, f: GalleryFilter): boolean {
  if (f.actor !== null && actorOf(row) !== f.actor) return false;
  if (f.invariant !== null && !row.expected.includes(f.invariant) && (row.fired[f.invariant] ?? 0) === 0) return false;
  return true;
}
