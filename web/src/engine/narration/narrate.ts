import {
  AccountKind,
  EventKind,
  FlagAsymmetric,
  FlagDelayed,
  FlagDuplicate,
  FlagMidStep,
  FlagReordered,
  FlagTorn,
  MsgKind,
  NodeID,
  PSPState,
  SwitchState,
  TimerKind,
  reasonNames,
  resultNames,
  statusNames,
  timerNames,
} from "../../gen/constants.ts";
import { invariantName, isNotification, isReply, msgName, stateName } from "../model/describe.ts";
import { accountBank, accountKind, accountLabel, nodeName, postingStep } from "../model/ids.ts";
import { formatPaise } from "../model/units.ts";
import { upperBound, type TraceIndex } from "../state/traceIndex.ts";
import type { TraceDecoder } from "../trace/decoder.ts";

/** How a caption reads: plain progress, a fault, an outcome, or the violation. */
export type CaptionTone = "info" | "fault" | "outcome" | "violation";

/** The clause a caption adds after a node that resumes the payment after its restart: "bank2, back after its outage, sends". */
export const AFTER_OUTAGE = ", back after its outage,";

export interface Caption {
  /** The event the caption describes; stepping to it moves the playhead there. */
  readonly seq: number;
  readonly text: string;
  readonly tone: CaptionTone;
}

/** What the trace records about the payment, read from its Pay message. */
interface PaymentFacts {
  readonly txn: bigint;
  readonly amount: bigint;
  readonly payer: bigint;
  readonly payee: bigint;
  readonly remitter: number;
  readonly beneficiary: number;
}

const terminal = new Set<number>([
  SwitchState.SwitchCompleted,
  SwitchState.SwitchFailed,
  SwitchState.SwitchReversed,
  PSPState.PSPCompleted,
  PSPState.PSPFailed,
  PSPState.PSPReversed,
]);

const timerPhrases: Readonly<Record<number, string>> = {
  [TimerKind.TimerRetry]: "retry timer",
  [TimerKind.TimerReserveDeadline]: "reserve deadline",
  [TimerKind.TimerCreditDeadline]: "credit deadline",
  [TimerKind.TimerClientDeadline]: "client deadline",
  [TimerKind.TimerStatusPoll]: "poll timer",
};

const deadlines = new Set<number>([TimerKind.TimerReserveDeadline, TimerKind.TimerCreditDeadline, TimerKind.TimerClientDeadline]);

/** "The PSP", "The switch", "bank2": the subject of a sentence. */
export function actor(node: number): string {
  if (node === NodeID.NodePSP) return "The PSP";
  if (node === NodeID.NodeSwitch) return "The switch";
  if (node === NodeID.NodeClient) return "The client";
  return nodeName(node);
}

/** The same name inside a sentence. */
function object(node: number): string {
  if (node === NodeID.NodePSP) return "the PSP";
  if (node === NodeID.NodeSwitch) return "the switch";
  if (node === NodeID.NodeClient) return "the client";
  return nodeName(node);
}

function possessive(node: number): string {
  return `${actor(node)}'s`;
}

function inr(paise: bigint): string {
  return `${formatPaise(paise)} INR`;
}

function timerPhrase(kind: number): string {
  return timerPhrases[kind] ?? `${timerNames[kind] ?? "unknown"} timer`;
}

/** The payment's amount and accounts from its first recorded Pay message, or null. */
function facts(d: TraceDecoder, events: readonly number[], txn: bigint): PaymentFacts | null {
  for (const s of events) {
    if (d.kind(s) === EventKind.EvSend && d.msg(s) === MsgKind.MsgPay) {
      const payer = d.account(s);
      const payee = d.account2(s);
      return { txn, amount: d.amount(s), payer, payee, remitter: accountBank(payer), beneficiary: accountBank(payee) };
    }
  }
  return null;
}

/** Names an account by its part in the payment where the trace shows one. */
function accountName(a: bigint, f: PaymentFacts | null): string {
  if (f !== null && a === f.payer) return `the payer (${accountLabel(a)})`;
  if (f !== null && a === f.payee) return `the payee (${accountLabel(a)})`;
  switch (accountKind(a)) {
    case AccountKind.KindHolds:
      return "holds";
    case AccountKind.KindPayable:
      return "settlement payable";
    case AccountKind.KindReceivable:
      return "settlement receivable";
    default:
      return accountLabel(a);
  }
}

/**
 * Builds the caption track of one payment from its recorded events, plus the
 * crashes and partitions of the nodes it involves while it is open. Each
 * caption describes one recorded event; nothing here decides what the
 * protocol should do. Ordinary deliveries are left out: the arrow shows them.
 */
export function narrate(d: TraceDecoder, index: TraceIndex, txn: bigint): Caption[] {
  const events = index.eventsOf(txn);
  if (events.length === 0) return [];
  const f = facts(d, events, txn);
  const n = new Narrator(d, index, f);
  const seqs = [...events, ...n.environment(events)].sort((a, b) => a - b);
  const out: Caption[] = [];
  for (const s of seqs) {
    const c = n.caption(s);
    if (c !== null) out.push(c);
  }
  return out;
}

/** Index of the caption in effect at seq: the last one at or before it, or -1. */
export function captionIndexAt(captions: readonly Caption[], seq: number): number {
  let lo = 0;
  let hi = captions.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((captions[mid]?.seq ?? 0) <= seq) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

class Narrator {
  private readonly d: TraceDecoder;
  private readonly index: TraceIndex;
  private readonly f: PaymentFacts | null;
  private readonly nodes: Set<number>;
  /** Sends per (sender, msg id), in seq order, to spot re-sends. */
  private readonly sends = new Map<string, number[]>();
  private readonly restarts: number[] = [];

  constructor(d: TraceDecoder, index: TraceIndex, f: PaymentFacts | null) {
    this.d = d;
    this.index = index;
    this.f = f;
    this.nodes = new Set([NodeID.NodePSP, NodeID.NodeSwitch]);
    if (f !== null) {
      this.nodes.add(f.remitter);
      this.nodes.add(f.beneficiary);
    }
    if (f !== null) {
      for (const s of index.eventsOf(f.txn)) {
        if (d.kind(s) !== EventKind.EvSend) continue;
        const key = `${d.node(s)}:${d.msgId(s).toString()}:${d.msg(s)}`;
        const list = this.sends.get(key) ?? [];
        list.push(s);
        this.sends.set(key, list);
      }
    }
  }

  /** Crashes, restarts, partitions, and heals of the payment's nodes between its first and last event. */
  environment(events: readonly number[]): number[] {
    const d = this.d;
    const out: number[] = [];
    const first = events[0] ?? 1;
    const last = events.at(-1) ?? first;
    for (let s = first; s <= last; s++) {
      const k = d.kind(s);
      if (k === EventKind.EvCrash || k === EventKind.EvRestart) {
        if (this.nodes.has(d.node(s))) out.push(s);
        if (k === EventKind.EvRestart) this.restarts.push(s);
      } else if ((k === EventKind.EvPartition || k === EventKind.EvHeal) && this.nodes.has(d.node(s)) && this.nodes.has(d.peer(s))) {
        out.push(s);
      }
    }
    return out;
  }

  caption(s: number): Caption | null {
    const d = this.d;
    switch (d.kind(s)) {
      case EventKind.EvSend:
        return this.resumed(s, this.send(s));
      case EventKind.EvDeliver:
        return this.deliver(s);
      case EventKind.EvDrop:
        return { seq: s, text: `The network loses the ${msgName(d.msg(s))} from ${object(d.peer(s))} to ${object(d.node(s))}.`, tone: "fault" };
      case EventKind.EvTransition:
        return this.transition(s);
      case EventKind.EvPosting:
        return this.posting(s);
      case EventKind.EvTimer:
        return this.timer(s);
      case EventKind.EvIgnored:
        return this.ignored(s);
      case EventKind.EvCrash:
        return { seq: s, text: `${actor(d.node(s))} crashes${crashDetail(d.flags(s))}.`, tone: "fault" };
      case EventKind.EvRestart:
        return { seq: s, text: `${actor(d.node(s))} restarts.`, tone: "info" };
      case EventKind.EvPartition: {
        const oneWay = (d.flags(s) & FlagAsymmetric) !== 0 ? " in one direction" : "";
        return { seq: s, text: `The network cuts ${object(d.node(s))} off from ${object(d.peer(s))}${oneWay}.`, tone: "fault" };
      }
      case EventKind.EvHeal:
        return { seq: s, text: `The partition between ${object(d.node(s))} and ${object(d.peer(s))} heals.`, tone: "info" };
      case EventKind.EvViolation:
        return {
          seq: s,
          text: `The invariant checker stops the run: ${invariantName(d.result(s))} is broken at ${object(d.node(s))}${d.amount(s) !== 0n ? `, ${inr(d.amount(s))}` : ""}.`,
          tone: "violation",
        };
      default:
        return null;
    }
  }

  /** 1 for the first send of a message, 2 for its first re-send, and so on. */
  private attempt(s: number): number {
    const d = this.d;
    const list = this.sends.get(`${d.node(s)}:${d.msgId(s).toString()}:${d.msg(s)}`) ?? [s];
    return upperBound(list, s);
  }

  /** Whether the sender restarted between the previous copy of this message and this one. */
  private afterRestart(s: number): boolean {
    const d = this.d;
    const list = this.sends.get(`${d.node(s)}:${d.msgId(s).toString()}:${d.msg(s)}`) ?? [];
    const prev = list[upperBound(list, s) - 2];
    if (prev === undefined) return false;
    return this.restarts.some((r) => r > prev && r < s && d.node(r) === d.node(s));
  }

  /**
   * Marks the first message a node sends for the payment after it restarts,
   * so the story shows the payment picking up where the crash left it.
   */
  private resumed(s: number, c: Caption): Caption {
    const d = this.d;
    const from = d.node(s);
    const lead = actor(from);
    if (this.f === null || !c.text.startsWith(`${lead} `)) return c;
    const restart = this.restarts.filter((r) => r < s && d.node(r) === from).at(-1);
    if (restart === undefined) return c;
    const events = this.index.eventsOf(this.f.txn);
    for (let i = upperBound(events, restart); i < events.length && (events[i] ?? s) < s; i++) {
      const e = events[i] ?? s;
      if (d.kind(e) === EventKind.EvSend && d.node(e) === from) return c;
    }
    return { ...c, text: `${lead}${AFTER_OUTAGE}${c.text.slice(lead.length)}` };
  }

  private send(s: number): Caption {
    const d = this.d;
    const msg = d.msg(s);
    const from = d.node(s);
    const to = d.peer(s);
    const name = msgName(msg);
    if (isReply(msg)) return { seq: s, text: this.reply(s), tone: "info" };
    const n = this.attempt(s);
    if (n > 1) {
      const lead = this.afterRestart(s) ? `${actor(from)}${AFTER_OUTAGE} sends` : `${actor(from)} sends`;
      return { seq: s, text: `${lead} the ${name} to ${object(to)} for the ${ordinal(n)} time.`, tone: "fault" };
    }
    const amount = this.f === null ? "" : inr(this.f.amount);
    switch (msg) {
      case MsgKind.MsgPay:
        return { seq: s, text: `${actor(from)} sends Pay for ${inr(d.amount(s))} to ${object(to)}.`, tone: "info" };
      case MsgKind.MsgStatus:
        return { seq: s, text: `${actor(from)} asks ${object(to)} for the status (Status).`, tone: "info" };
      case MsgKind.MsgDebitReserve:
        return { seq: s, text: `${actor(from)} asks ${object(to)} to reserve ${amount} (DebitReserve).`, tone: "info" };
      case MsgKind.MsgCredit:
        return { seq: s, text: `${actor(from)} asks ${object(to)} to credit ${amount} to the payee (Credit).`, tone: "info" };
      case MsgKind.MsgDebitCommit:
        return { seq: s, text: `${actor(from)} asks ${object(to)} to commit the debit (DebitCommit).`, tone: "info" };
      case MsgKind.MsgDebitVoid:
        return { seq: s, text: `${actor(from)} asks ${object(to)} to void the debit (DebitVoid).`, tone: "info" };
      case MsgKind.MsgCreditCancel:
        return { seq: s, text: `${actor(from)} asks ${object(to)} to cancel the credit (CreditCancel).`, tone: "info" };
      default:
        return { seq: s, text: `${actor(from)} sends ${name} to ${object(to)}.`, tone: "info" };
    }
  }

  private reply(s: number): string {
    const d = this.d;
    const msg = d.msg(s);
    const from = actor(d.node(s));
    const to = object(d.peer(s));
    if (isNotification(d, s)) {
      return `${from} notifies ${to} without being asked: the payment is ${statusNames[d.stateTo(s)] ?? "UNKNOWN"} (StatusReply notification).`;
    }
    if (msg === MsgKind.MsgStatusReply || msg === MsgKind.MsgClientReply) {
      return `${from} tells ${to} the payment is ${statusNames[d.stateTo(s)] ?? "UNKNOWN"} (${msgName(msg)}).`;
    }
    const reason = d.stateFrom(s);
    const why = reason !== 0 ? `, reason ${reasonNames[reason] ?? String(reason)}` : "";
    return `${from} answers ${resultNames[d.result(s)] ?? "NONE"}${why} (${msgName(msg)}).`;
  }

  private deliver(s: number): Caption | null {
    const d = this.d;
    const flags = d.flags(s);
    const name = msgName(d.msg(s));
    if ((flags & FlagDuplicate) !== 0) return { seq: s, text: `A duplicate ${name} reaches ${object(d.node(s))}.`, tone: "fault" };
    if ((flags & (FlagDelayed | FlagReordered)) !== 0) {
      return { seq: s, text: `The ${name} from ${object(d.peer(s))} reaches ${object(d.node(s))} late.`, tone: "fault" };
    }
    return null;
  }

  private transition(s: number): Caption {
    const d = this.d;
    const node = d.node(s);
    const to = d.stateTo(s);
    const tone = terminal.has(to) ? "outcome" : "info";
    if (node === NodeID.NodeSwitch) return { seq: s, text: `The switch moves the payment to ${stateName(to)}.`, tone };
    if (node === NodeID.NodePSP) return { seq: s, text: `The PSP records the payment as ${stateName(to)}.`, tone };
    return { seq: s, text: `${actor(node)} records ${stateName(to)}.`, tone };
  }

  private posting(s: number): Caption {
    const d = this.d;
    const step = postingStep(d.msg(s));
    const from = accountName(d.account(s), this.f);
    const to = accountName(d.account2(s), this.f);
    return { seq: s, text: `${actor(d.node(s))} posts the ${step}: ${inr(d.amount(s))} from ${from} to ${to}.`, tone: "info" };
  }

  private timer(s: number): Caption {
    const d = this.d;
    const kind = d.result(s);
    const node = d.node(s);
    const what = `${possessive(node)} ${timerPhrase(kind)} fires`;
    if (!deadlines.has(kind)) return { seq: s, text: `${what}.`, tone: "info" };
    if (this.ignoredBy(s)) return { seq: s, text: `${what}, after the payment has moved on.`, tone: "info" };
    return { seq: s, text: `${what}${this.outstanding(s, node)}.`, tone: "fault" };
  }

  /** Whether the event right after the timer records it being ignored. */
  private ignoredBy(timer: number): boolean {
    const d = this.d;
    const next = timer + 1;
    return next <= d.length && d.kind(next) === EventKind.EvIgnored && d.causeSeq(next) === timer;
  }

  /**
   * What happened to the last request the node sent for this payment before
   * the deadline: still to arrive, lost every time, or answered too late.
   */
  private outstanding(timer: number, node: number): string {
    const d = this.d;
    const events = this.f === null ? [] : this.index.eventsOf(this.f.txn);
    let req = 0;
    for (let i = upperBound(events, timer) - 1; i >= 0; i--) {
      const s = events[i] ?? 0;
      if (d.kind(s) === EventKind.EvSend && d.node(s) === node && !isReply(d.msg(s))) {
        req = s;
        break;
      }
    }
    if (req === 0) return "";
    const id = d.msgId(req);
    const name = msgName(d.msg(req));
    let delivered = false;
    let lateDelivery = false;
    let copies = 0;
    let lost = 0;
    for (const s of events) {
      if (d.msgId(s) !== id || d.msg(s) !== d.msg(req)) continue;
      if (d.kind(s) === EventKind.EvSend && d.node(s) === node && s < timer) copies++;
      if (d.kind(s) === EventKind.EvDrop && s < timer) lost++;
      if (d.kind(s) === EventKind.EvDeliver && d.peer(s) === node) {
        if (s < timer) delivered = true;
        else lateDelivery = true;
      }
    }
    if (delivered) return "";
    if (lateDelivery) return ` before the ${name} arrives`;
    if (copies > 0 && lost === copies) return copies === 1 ? `: the ${name} was lost` : `: all ${copies} copies of the ${name} were lost`;
    return `: no ${name} has arrived`;
  }

  private ignored(s: number): Caption {
    const d = this.d;
    const node = d.node(s);
    if (d.msg(s) === MsgKind.MsgNone) {
      return { seq: s, text: `${actor(node)} ignores its stale ${timerPhrase(d.result(s))}.`, tone: "info" };
    }
    const cause = d.causeSeq(s);
    const dup = cause >= 1 && cause <= d.length && (d.flags(cause) & FlagDuplicate) !== 0 ? "duplicate " : "";
    const result = resultNames[d.result(s)] ?? "";
    const what = `${msgName(d.msg(s))}${result !== "" && result !== "NONE" ? ` ${result}` : ""}`;
    return { seq: s, text: `${actor(node)} ignores the ${dup}${what} from ${object(d.peer(s))}.`, tone: "info" };
  }
}

function crashDetail(flags: number): string {
  if ((flags & FlagTorn) !== 0) return " with a torn write";
  if ((flags & FlagMidStep) !== 0) return " in the middle of a step";
  return "";
}

/** An ordinal in figures: 2nd, 3rd, 10th, 21st, 112th. */
export function ordinal(n: number): string {
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${String(n)}${suffix}`;
}
