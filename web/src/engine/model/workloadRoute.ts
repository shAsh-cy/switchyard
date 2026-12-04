import type { Workload } from "../../fixtures/catalog.ts";
import { defaultUrlState, type UrlState } from "../url/urlState.ts";

type WorkloadFields = Pick<UrlState, "payments" | "accounts" | "banks" | "faultPhaseMs">;

/**
 * The workload fields of a link: a run's workload, or the url module's
 * defaults (the simulator's default workload) when the run names none.
 */
export function workloadRoute(w: Workload | undefined): WorkloadFields {
  if (w === undefined) {
    return { payments: defaultUrlState.payments, accounts: defaultUrlState.accounts, banks: defaultUrlState.banks, faultPhaseMs: defaultUrlState.faultPhaseMs };
  }
  return { payments: w.payments, accounts: w.accounts, banks: w.banks, faultPhaseMs: w.faultPhaseMs };
}
