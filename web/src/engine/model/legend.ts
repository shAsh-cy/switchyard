import { EventKind } from "../../gen/constants.ts";
import type { CaptionTone } from "../narration/narrate.ts";
import type { TraceDecoder } from "../trace/decoder.ts";
import { FlightStatus } from "../timeline/model.ts";
import { isReply } from "./describe.ts";

/** The entries of the timeline legend, by the glyph each explains. */
export type LegendKey =
  | "request"
  | "reply"
  | "lost"
  | "duplicated"
  | "delayed"
  | "in flight"
  | "state chip"
  | "posting"
  | "timer"
  | "violation"
  | "freeze-frame step"
  | "causal chain"
  | "node down, partition"
  | "crash"
  | "restart"
  | "faint"
  | "axis break"
  | "+N unlabelled"
  | "story step: fault or retry"
  | "story step: outcome"
  | "overview";

/** What the legend reads to decide which glyphs the current view draws. */
export interface LegendSource {
  readonly decoder: Pick<TraceDecoder, "kind" | "msg">;
  readonly flightSend: ArrayLike<number>;
  readonly flightStatus: ArrayLike<number>;
}

/** The view the legend describes. */
export interface LegendView {
  /** The selected payment's events and flight indices; null for every payment, where every glyph may show. */
  readonly events: readonly number[] | null;
  readonly flights: Iterable<number> | null;
  /** Whether a node-down or partition band overlaps the payment on its lanes. */
  readonly bands: boolean;
  readonly tones: ReadonlySet<CaptionTone>;
  /** A freeze-frame is up: numbered steps and the causal chain. */
  readonly frozen: boolean;
  /** The causal chain of the focused event is highlighted. */
  readonly chain: boolean;
  /** Other payments' traffic is drawn. */
  readonly allTraffic: boolean;
  /** The time axis has breaks. */
  readonly breaks: boolean;
  /** Some arrows may go without a label: a long payment, all traffic, or a phone's plot. */
  readonly crowded: boolean;
}

const ALL: readonly LegendKey[] = [
  "request",
  "reply",
  "lost",
  "duplicated",
  "delayed",
  "in flight",
  "state chip",
  "posting",
  "timer",
  "violation",
  "freeze-frame step",
  "causal chain",
  "node down, partition",
  "crash",
  "restart",
  "faint",
  "axis break",
  "+N unlabelled",
  "story step: fault or retry",
  "story step: outcome",
  "overview",
];

/**
 * The legend entries whose glyphs the current view draws: the selected
 * payment's message kinds and fates, its event kinds, and the parts the
 * view state adds (a freeze-frame's steps and chain, other traffic, axis
 * breaks). Without a payment every entry may apply.
 */
export function legendKeys(m: LegendSource, v: LegendView): Set<LegendKey> {
  if (v.events === null || v.flights === null) return new Set(ALL);
  const keys = new Set<LegendKey>(["faint", "overview"]);
  const d = m.decoder;
  for (const i of v.flights) {
    keys.add("in flight");
    keys.add(isReply(d.msg(m.flightSend[i] ?? 1)) ? "reply" : "request");
    const status = m.flightStatus[i];
    if (status === FlightStatus.Dropped) keys.add("lost");
    if (status === FlightStatus.Duplicate) keys.add("duplicated");
    if (status === FlightStatus.Delayed) keys.add("delayed");
  }
  for (const s of v.events) {
    const kind = d.kind(s);
    if (kind === EventKind.EvTransition) keys.add("state chip");
    else if (kind === EventKind.EvPosting) keys.add("posting");
    else if (kind === EventKind.EvTimer) keys.add("timer");
    else if (kind === EventKind.EvViolation) keys.add("violation");
  }
  if (v.allTraffic) {
    // Other payments' messages may be any kind and fate.
    for (const k of ["request", "reply", "lost", "duplicated", "delayed", "in flight"] as const) keys.add(k);
  }
  if (v.frozen) {
    keys.add("freeze-frame step");
    keys.add("violation");
  }
  if (v.frozen || v.chain) keys.add("causal chain");
  if (v.bands) keys.add("node down, partition");
  // A node-down band's edges: where the node crashed and where it came back (design review 9, H2).
  if (v.bands) {
    keys.add("crash");
    keys.add("restart");
  }
  if (v.breaks) keys.add("axis break");
  if (v.crowded) keys.add("+N unlabelled");
  if (v.tones.has("fault")) keys.add("story step: fault or retry");
  if (v.tones.has("outcome")) keys.add("story step: outcome");
  return keys;
}

/**
 * What faint arrows mean in the view: always messages not reached yet, and with all traffic another payment's. A
 * freeze-frame draws no message of its payment off the chain (its breaks count them), so it adds none.
 */
export function faintMeaning(v: Pick<LegendView, "frozen" | "allTraffic">): string {
  return v.allTraffic ? "not reached yet or another payment" : "not reached yet";
}
