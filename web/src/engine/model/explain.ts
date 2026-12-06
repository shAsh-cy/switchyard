import { CreditState, EventKind, InvariantID, MsgKind, Result } from "../../gen/constants.ts";
import { summarizeLedger, type ReplayState, type ViolationRecord } from "../state/replay.ts";
import type { TraceIndex } from "../state/traceIndex.ts";
import { invariantLabel, invariantName, msgName } from "./describe.ts";
import { accountLabel, nodeName } from "./ids.ts";
import { formatPaise } from "./units.ts";

export interface ViolationExplanation {
  /** One line: what went wrong, the money at stake, and the invariant. */
  readonly headline: string;
  /** What the trace shows led to it. */
  readonly detail: string;
  /** The rule that should have prevented it, from docs/INVARIANTS.md. */
  readonly rule: string;
  /** Events the detail refers to, in seq order: the steps of the freeze-frame. */
  readonly cites: readonly number[];
}

const rules: Record<number, string> = {
  [InvariantID.InvI1]: "Every posting moves one amount between two accounts of the same bank, and each bank's trial balance stays zero.",
  [InvariantID.InvI2]: "Reserve, commit, void, and credit each take effect at most once per transaction.",
  [InvariantID.InvI3]: "No transaction is ever both credited and voided, and a debit is committed only if its credit was applied.",
  [InvariantID.InvI4]: "No customer available balance and no holds balance goes negative.",
  [InvariantID.InvI5]: "A terminal status never changes, and the PSP reports only what the switch decided.",
  [InvariantID.InvI6]: "One idempotency key maps to one transaction and one result.",
  [InvariantID.InvI7]: "At quiescence customer money equals the initial total, holds are zero, and payables equal receivables.",
  [InvariantID.InvI8]: "Every payment reaches a terminal state once faults stop.",
  [InvariantID.InvI9]: "COMPLETED means debit committed and credit applied exactly once; FAILED and REVERSED mean no net movement.",
};

/**
 * Explains a violation in plain language from what the trace recorded up to
 * and including it. `state` must be the state at the violation's seq.
 */
export function explainViolation(v: ViolationRecord, state: ReplayState, index: TraceIndex): ViolationExplanation {
  const tag = invariantLabel(v.invariant);
  const amount = `${formatPaise(v.amount)} INR`;
  const rule = rules[v.invariant] ?? invariantName(v.invariant);
  const t = state.txns.get(v.txn);
  const where = `${nodeName(v.node)}, txn ${v.txn}`;
  const generic: ViolationExplanation = {
    headline: `${invariantName(v.invariant)} violated at ${where}${v.amount !== 0n ? `: ${amount}` : ""} (${tag})`,
    detail: `The checker for ${invariantName(v.invariant)} stopped the run at event ${v.seq}.`,
    rule,
    cites: [v.seq],
  };
  switch (v.invariant) {
    case InvariantID.InvI3: {
      if (t !== undefined && t.postings.void > 0 && t.postings.credit > t.postings.void) {
        const cancel = cancelWithoutTombstone(index, v.txn);
        // In the order it happened (design review 9, finding 11).
        const told: [number, string][] = [[t.postings.void, `At event ${t.postings.void} the switch voided the reserved debit, returning the money to the payer.`]];
        if (cancel !== null) told.push([cancel, `At event ${cancel} ${nodeName(index.decoder.node(cancel))} answered CreditCancel with CANCELLED without recording a CREDIT_CANCELLED tombstone, so nothing would refuse a late Credit.`]);
        told.push([t.postings.credit, `At event ${t.postings.credit} ${nodeName(t.beneficiary)} applied a late Credit for the same payment, so the payee was paid with money the payer still holds.`]);
        return {
          headline: `Credit applied after the debit was voided: ${amount} created (${tag})`,
          detail: told
            .sort((a, b) => a[0] - b[0])
            .map(([, s]) => s)
            .join(" "),
          rule,
          cites: sorted([cancel ?? 0, t.postings.void, t.postings.credit, v.seq]),
        };
      }
      if (t !== undefined && t.postings.credit > 0 && t.postings.void > t.postings.credit) {
        return {
          headline: `Debit voided after the credit was applied: ${amount} created (${tag})`,
          detail: `${nodeName(t.beneficiary)} applied the credit at event ${t.postings.credit}, and the payer bank voided the debit at event ${t.postings.void}.`,
          rule,
          cites: sorted([t.postings.credit, t.postings.void, v.seq]),
        };
      }
      return {
        headline: `Debit committed without an applied credit (${tag})`,
        detail: `Transaction ${v.txn} committed its debit before any credit posting was recorded.`,
        rule,
        cites: sorted([t?.postings.commit ?? 0, v.seq]),
      };
    }
    case InvariantID.InvI2: {
      const steps = t === undefined ? [] : Object.entries<number>(t.postingCounts).filter(([, n]) => n > 1).map(([s]) => s);
      return {
        headline: `${steps[0] ?? "A step"} applied twice for txn ${v.txn}: ${amount} moved again (${tag})`,
        detail: `A second posting for the same transaction and step was recorded at ${where}.`,
        rule,
        cites: [v.seq],
      };
    }
    case InvariantID.InvI4: {
      const d = index.decoder;
      const cause = d.causeSeq(v.seq);
      if (cause < 1 || d.kind(cause) !== EventKind.EvPosting) return generic;
      const step = msgName(d.msg(cause));
      return {
        headline: `${step} drove a balance negative: ${amount} at ${where} (${tag})`,
        detail: `At event ${cause} ${nodeName(v.node)} posted ${step} for ${amount}, moving money from ${accountLabel(d.account(cause))} to ${accountLabel(d.account2(cause))}, and left ${accountLabel(d.account(cause))} below zero.`,
        rule,
        cites: sorted([cause, v.seq]),
      };
    }
    case InvariantID.InvI7: {
      const l = summarizeLedger(state);
      return {
        headline: `Money not conserved at quiescence: ${formatPaise(l.customerDrift)} INR unaccounted for (${tag})`,
        detail: `Customer money plus holds differs from the initial total by ${formatPaise(l.customerDrift)} INR; holds total ${formatPaise(l.holds)} INR.`,
        rule,
        cites: [v.seq],
      };
    }
    case InvariantID.InvI8:
      return {
        headline: `Payment ${v.txn} never reached a terminal state (${tag})`,
        detail: `After faults stopped, txn ${v.txn} was still not terminal when the liveness bound elapsed.`,
        rule,
        cites: [v.seq],
      };
    default:
      return generic;
  }
}

/** Distinct positive seqs in ascending order. */
function sorted(seqs: readonly number[]): number[] {
  return [...new Set(seqs.filter((s) => s > 0))].sort((a, b) => a - b);
}

/** Finds a CANCELLED reply from a bank that recorded no tombstone first. */
function cancelWithoutTombstone(index: TraceIndex, txn: bigint): number | null {
  const d = index.decoder;
  let tombstone = false;
  for (const s of index.eventsOf(txn)) {
    if (d.kind(s) === EventKind.EvTransition && d.stateTo(s) === CreditState.CreditCancelled) tombstone = true;
    if (
      d.kind(s) === EventKind.EvSend &&
      d.msg(s) === MsgKind.MsgCancelReply &&
      d.result(s) === Result.ResultCancelled &&
      !tombstone
    ) {
      return s;
    }
  }
  return null;
}
