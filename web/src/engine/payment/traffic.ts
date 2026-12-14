import { EventKind, NodeID, Result, resultNames, statusNames } from "../../gen/constants.ts";
import { invariantName, isNotification, isReply, messageResult, msgName, stateName, timerName } from "../model/describe.ts";
import type { TimelineModel } from "../timeline/model.ts";
import type { PaymentModel } from "./model.ts";
import { aspectOf } from "./parts.ts";
import type { Aspect, Car } from "./types.ts";

/**
 * What the train graph writes on the run's traffic. The selected payment's
 * messages and events are read from its shared model (its cars, signals,
 * deadlines, and violation), so the graph and the yard name them alike; the
 * rest of the run, which the graph draws behind the payment in all-traffic
 * mode or on its own without a payment, has no payment model and is named
 * from the trace with the same derivations the model uses.
 */

/** A message as the graph labels it. */
export interface MessageText {
  /** "CreditReply". */
  readonly name: string;
  /** "CREDITED", "DECLINED (INSUFFICIENT_FUNDS)", or null for a request. */
  readonly outcome: string | null;
  readonly reply: boolean;
  /** The switch's unsolicited terminal StatusReply (ADR 0016). */
  readonly notification: boolean;
  /** The outcome's signal aspect, the same as the yard's for the state it reports; dark for a request. */
  readonly aspect: Aspect;
}

/** A state change, timer, or violation as the graph labels it. */
export interface EventText {
  /** "DEBIT_RESERVED", "credit deadline", "I3 atomicity broken". */
  readonly text: string;
  readonly aspect: Aspect;
  /** A PSP's or the switch's final state: drawn bold. */
  readonly terminal: boolean;
}

/** The names the train graph writes, by flight index of the run's TimelineModel and by event. */
export interface TrafficText {
  message(flight: number): MessageText;
  /** The text of a transition, timer, or violation; null for any other kind of event. */
  event(seq: number): EventText | null;
}

/** The aspect of each result and status a reply carries, by the name the trace's constants give it. */
const OUTCOME_ASPECTS: ReadonlyMap<string, Aspect> = new Map<string, Aspect>([
  [resultNames[Result.ResultReserved] ?? "", "caution"],
  [resultNames[Result.ResultOpened] ?? "", "caution"],
  [resultNames[Result.ResultDeclined] ?? "", "danger"],
  [resultNames[Result.ResultCommitted] ?? "", "clear"],
  [resultNames[Result.ResultCredited] ?? "", "clear"],
  [resultNames[Result.ResultAlreadyCredited] ?? "", "clear"],
  [resultNames[Result.ResultVoided] ?? "", "reversed"],
  [resultNames[Result.ResultCancelled] ?? "", "reversed"],
  [statusNames[1] ?? "", "caution"],
  [statusNames[2] ?? "", "clear"],
  [statusNames[3] ?? "", "danger"],
  [statusNames[4] ?? "", "reversed"],
  [statusNames[5] ?? "", "danger"],
]);

/** The signal aspect of a reply's outcome; caution for one not listed (UNKNOWN), dark for a request's null. */
export function outcomeAspect(outcome: string | null): Aspect {
  return outcome === null ? "dark" : (OUTCOME_ASPECTS.get(outcome) ?? "caution");
}

function withReason(outcome: string | null, reason: string | null): string | null {
  return outcome !== null && reason !== null ? `${outcome} (${reason})` : outcome;
}

function carText(c: Car): MessageText {
  return {
    name: c.name,
    outcome: withReason(c.outcome, c.reason),
    reply: c.kind === "reply",
    notification: c.notification,
    aspect: outcomeAspect(c.outcome),
  };
}

/**
 * The run's traffic named for the train graph: the run's flights and events
 * (its TimelineModel), with the selected payment's model, or null without one. Each message's and event's text is built the
 * first time it is asked for and kept, so a redraw allocates nothing for it.
 */
export class RunTraffic implements TrafficText {
  readonly payment: PaymentModel | null;
  private readonly run: TimelineModel;
  private readonly messages = new Map<number, MessageText>();
  private readonly events = new Map<number, EventText | null>();

  constructor(run: TimelineModel, payment: PaymentModel | null) {
    this.run = run;
    this.payment = payment;
    for (const c of payment?.cars ?? []) this.messages.set(c.flight, carText(c));
  }

  message(flight: number): MessageText {
    let m = this.messages.get(flight);
    if (m === undefined) {
      m = this.fromTrace(this.run.flightSend[flight] ?? 0);
      this.messages.set(flight, m);
    }
    return m;
  }

  event(seq: number): EventText | null {
    let e = this.events.get(seq);
    if (e === undefined) {
      e = this.describe(seq);
      this.events.set(seq, e);
    }
    return e;
  }

  private fromTrace(send: number): MessageText {
    const d = this.run.decoder;
    const msg = d.msg(send);
    const r = messageResult(d, send);
    return { name: msgName(msg), outcome: withReason(r.outcome, r.reason), reply: isReply(msg), notification: isNotification(d, send), aspect: outcomeAspect(r.outcome) };
  }

  private describe(seq: number): EventText | null {
    const d = this.run.decoder;
    const p = this.payment;
    const mine = p !== null && d.txn(seq) === p.txn;
    switch (d.kind(seq)) {
      case EventKind.EvTransition:
        return mine ? this.signalText(p, seq) : stateText(d.node(seq), d.stateTo(seq));
      case EventKind.EvTimer: {
        const deadline = mine ? p.deadlines.find((x) => x.seq === seq) : undefined;
        return { text: deadline?.name ?? timerName(d.result(seq)), aspect: "dark", terminal: false };
      }
      case EventKind.EvViolation: {
        const v = mine ? p.frameAt(seq).violation : null;
        return { text: `${v?.name ?? invariantName(d.result(seq))} broken`, aspect: "danger", terminal: true };
      }
      default:
        return null;
    }
  }

  /** A transition of the payment: the signal its station shows after it, in the model's frame at the event. */
  private signalText(p: PaymentModel, seq: number): EventText {
    const d = this.run.decoder;
    const node = d.node(seq);
    const station = p.frameAt(seq).stations.find((s) => s.station.node === node);
    const to = d.stateTo(seq);
    const signal = station?.signals.find((s) => s.state === to);
    if (signal === undefined) return stateText(node, to);
    return { text: signal.name, aspect: signal.aspect, terminal: isTerminal(node, signal.aspect) };
  }
}

function stateText(node: number, state: number): EventText {
  const aspect = aspectOf(state);
  return { text: stateName(state), aspect, terminal: isTerminal(node, aspect) };
}

/** A final state of the payment's coordinators, the PSP and the switch; a bank's states stay regular weight. */
function isTerminal(node: number, aspect: Aspect): boolean {
  return (node === NodeID.NodePSP || node === NodeID.NodeSwitch) && aspect !== "caution" && aspect !== "dark";
}
