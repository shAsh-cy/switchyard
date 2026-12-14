import type { ReplayRequest } from "../sim/engine.ts";
import type { UrlState } from "./urlState.ts";

/**
 * The run a route names: its seed, profile, and injected bugs, and its
 * workload when the link carries all of it, so a link to a run recorded
 * with a workload of its own (a bundled story, or that story without its
 * bug) replays the same trace. Null when the route names no run.
 */
export function requestOf(route: UrlState): ReplayRequest | null {
  if (route.seed === null || route.profile === null) return null;
  const { payments, accounts, banks, faultPhaseMs } = route;
  const base = { seed: route.seed, profile: route.profile, mutations: route.mutations };
  if (payments === null || accounts === null || banks === null || faultPhaseMs === null) return base;
  return { ...base, workload: { payments, accounts, banks, faultPhaseMs } };
}

/**
 * The same run with no bug injected: the same seed, fault profile, and
 * workload, every mutation off. Only the simulator can run it; a bundled
 * story has no recorded counterpart.
 */
export function withoutBugs(req: ReplayRequest): ReplayRequest {
  const run = { seed: req.seed, profile: req.profile, mutations: [] };
  return req.workload === undefined ? run : { ...run, workload: req.workload };
}
