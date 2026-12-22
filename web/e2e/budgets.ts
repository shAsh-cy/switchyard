import { expect } from "@playwright/test";

/**
 * Time budgets (frame times, first frame, the caught bug's playing time)
 * depend on the machine, so the correctness gate does not assert them:
 * `make e2e` runs the tests that measure them and logs the numbers, and
 * `make e2e-budgets` (E2E_BUDGETS=1, the tests tagged @budget) asserts the
 * budgets, in the quality workflow's browser-budgets job.
 */
export const BUDGET = { tag: "@budget" };

const asserted = process.env.E2E_BUDGETS === "1";

/** Asserts `value < limit` in a budget run; otherwise only logs it. */
export function withinBudget(value: number | undefined, limit: number, what: string): void {
  console.log(`budget: ${what} ${String(value)} (limit ${String(limit)})`);
  if (asserted) expect(value, what).toBeLessThan(limit);
}
