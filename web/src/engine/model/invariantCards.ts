import { InvariantID, invariantNames } from "../../gen/constants.ts";
import { equivalentAdr, undetected } from "./mutationFacets.ts";
import type { MutationTable } from "./mutationTable.ts";

/** When the simulator checks an invariant (docs/INVARIANTS.md). */
export type CheckedWhen = "every event" | "quiescence" | "client";

/** The statement of each invariant, as docs/INVARIANTS.md words it. */
const statements: Readonly<Record<number, { readonly text: string; readonly when: CheckedWhen }>> = {
  [InvariantID.InvI1]: { when: "every event", text: "Every posting balances, each bank's trial balance is zero, and customer money plus holds plus payables minus receivables equals the initial total." },
  [InvariantID.InvI2]: { when: "every event", text: "Reserve, commit, void, and credit each take effect at most once per transaction." },
  [InvariantID.InvI3]: { when: "every event", text: "No transaction is ever both credited and voided, and a debit is committed only if its credit was applied." },
  [InvariantID.InvI4]: { when: "every event", text: "No customer available balance and no holds balance goes negative." },
  [InvariantID.InvI5]: { when: "every event", text: "A terminal status never changes, and a terminal status reported by the PSP always matches the switch." },
  [InvariantID.InvI6]: { when: "every event", text: "One idempotency key maps to one transaction and one result. Reuse with a different fingerprint is always rejected." },
  [InvariantID.InvI7]: { when: "quiescence", text: "Total customer money equals the initial total, all holds are zero, and total payables equal total receivables." },
  [InvariantID.InvI8]: { when: "quiescence", text: "Every transaction is terminal at the switch, and the PSP agrees." },
  [InvariantID.InvI9]: { when: "quiescence", text: "COMPLETED means the debit was committed and the credit applied exactly once. FAILED and REVERSED mean no net movement." },
  [InvariantID.InvI10]: { when: "client", text: "A payment moves money only between accounts of the tenant it names, and a bank opens an account on one set of terms only." },
  [InvariantID.InvI11]: { when: "every event", text: "A bank never answers the same request, the same (sender, msg_id), two different ways." },
};

export const checkedWhenText: Readonly<Record<CheckedWhen, string>> = {
  "every event": "Checked after every event",
  quiescence: "Checked at quiescence",
  client: "Checked by the simulated client",
};

export interface MutationHit {
  readonly id: string;
  readonly title: string;
  /** Searches in which this invariant fired first. 0 when it is only expected to. */
  readonly count: number;
  readonly searches: number;
  readonly expected: boolean;
  /** No measured search detected the mutation at all, so nothing fired. */
  readonly undetected: boolean;
  /** An equivalent mutation: it changes nothing observable, so no invariant can detect it. */
  readonly byDesign: boolean;
}

export interface InvariantCard {
  readonly id: number;
  readonly code: string;
  readonly name: string;
  readonly statement: string | null;
  readonly when: CheckedWhen | null;
  /** Mutations that made it fire, most often first, then mutations only expected to. */
  readonly hits: readonly MutationHit[];
  /** The hits that made it fire first in some search: "Violated by". */
  readonly violatedBy: readonly MutationHit[];
  /** The hits expected to break it that never made it fire first, caught by another invariant or not at all. */
  readonly notCaught: readonly MutationHit[];
}

/**
 * One card per invariant the generated constants define, with the mutations
 * that broke it in the measured table ("fired") and those expected to
 * ("expected").
 */
export function invariantCards(t: MutationTable): InvariantCard[] {
  return Object.values(InvariantID)
    .filter((id) => id !== InvariantID.InvNone)
    .sort((a, b) => a - b)
    .map((id) => {
      const code = `I${String(id)}`;
      const hits: MutationHit[] = t.mutations
        .map((m) => ({ id: m.id, title: m.title, count: m.fired[code] ?? 0, searches: m.searches, expected: m.expected.includes(code), undetected: undetected(t, m), byDesign: equivalentAdr(m) !== null }))
        .filter((h) => h.count > 0 || h.expected)
        .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id, "en", { numeric: true }));
      const s = statements[id];
      const violatedBy = hits.filter((h) => h.count > 0);
      const notCaught = hits.filter((h) => h.count === 0);
      return { id, code, name: invariantNames[id] ?? code, statement: s?.text ?? null, when: s?.when ?? null, hits, violatedBy, notCaught };
    });
}
