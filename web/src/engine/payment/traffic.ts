import { EventKind, NodeID } from "../../gen/constants.ts";
import { invariantName, isNotification, isReply, messageResult, msgName, stateName, timerName } from "../model/describe.ts";
import { messageText, type MessageText } from "./messageText.ts";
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
  /** The message sent at event `seq` (an EvSend), as every copy of it is labelled. */
  sent(seq: number): MessageText;
  /** The text of a transition, timer, or violation; null for any other kind of event. */
  event(seq: number): EventText | null;
}

/** Each car's text, built the first time a view asks for it and shared by every view of the payment. */
const carTexts = new WeakMap<Car, MessageText>();

/** The text of a car of a payment's model. */
export function carText(c: Car): MessageText {
  let t = carTexts.get(c);
  if (t === undefined) {
    t = messageText(c.name, c, c.kind === "reply", c.notification);
    carTexts.set(c, t);
  }
  return t;
}

/**
 * The run's traffic named for the train graph: the run's flights and events
 * (its TimelineModel), with the selected payment's model, or null without one. Each message's and event's text is built the
 * first time it is asked for and kept, so a redraw allocates nothing for it.
 */
export class RunTraffic implements TrafficText {
  readonly payment: PaymentModel | null;
  private readonly run: TimelineModel;
  /** By the seq of the message's send: every copy of a message (a duplicate) reads the same. */
  private readonly messages = new Map<number, MessageText>();
  private readonly events = new Map<number, EventText | null>();

  constructor(run: TimelineModel, payment: PaymentModel | null) {
    this.run = run;
    this.payment = payment;
    for (const c of payment?.cars ?? []) this.messages.set(c.send, carText(c));
  }

  message(flight: number): MessageText {
    return this.sent(this.run.flightSend[flight] ?? 0);
  }

  sent(seq: number): MessageText {
    let m = this.messages.get(seq);
    if (m === undefined) {
      m = this.fromTrace(seq);
      this.messages.set(seq, m);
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
    return messageText(msgName(msg), messageResult(d, send), isReply(msg), isNotification(d, send));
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
