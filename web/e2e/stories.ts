import { readFileSync } from "node:fs";
import { EventKind, TraceHeaderSize, TraceRecordOffset, TraceRecordSize } from "../src/gen/constants.ts";

/** The bundled stories (src/fixtures/stories.json), as the specs read them. */
export const fixtures = new URL("../src/fixtures/", import.meta.url);

export interface Story {
  readonly id: string;
  readonly file: string;
  readonly seed: string;
  readonly profile: string;
  readonly mutations: readonly string[];
  readonly focusTxn: string;
  readonly workload: { readonly payments: number; readonly accounts: number; readonly banks: number; readonly faultPhaseMs: number };
  readonly events: number;
  readonly violation: { readonly invariantId: number } | null;
}

export const manifest = JSON.parse(readFileSync(new URL("stories.json", fixtures), "utf8")) as { stories: Story[] };

export function story(id: string): Story {
  const s = manifest.stories.find((x) => x.id === id);
  if (s === undefined) throw new Error(`story ${id} missing`);
  return s;
}

/** The first Violation record of a bundled trace: its sequence number and its cause. */
export function violation(s: Story): { seq: number; cause: number } {
  const b = readFileSync(new URL(s.file, fixtures));
  for (let off = TraceHeaderSize; off < b.length; off += TraceRecordSize) {
    if (b[off + TraceRecordOffset.kind] === EventKind.EvViolation) {
      return { seq: (off - TraceHeaderSize) / TraceRecordSize + 1, cause: Number(b.readBigUInt64LE(off + TraceRecordOffset.cause)) };
    }
  }
  throw new Error(`${s.file} has no violation`);
}

export function violationSeq(s: Story): number {
  return violation(s).seq;
}

/** The deep link that opens a story with a violation on its freeze-frame. */
export function freezeFrameUrl(s: Story): string {
  return `/?seed=${s.seed}&profile=${s.profile}&mut=${s.mutations.join(",")}&at=${String(violationSeq(s))}&txn=${s.focusTxn}`;
}
