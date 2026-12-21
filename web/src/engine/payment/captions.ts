import { AccountKind, EventKind, FlagAsymmetric, FlagDelayed, FlagDuplicate, FlagMidStep, FlagReordered, FlagTorn, MsgKind, NodeID, PaymentStatus, SwitchState, resultNames, statusNames } from "../../gen/constants.ts";
import { invariantName, isDeadline, isNotification, isReply, isTerminal, messageResult, msgName, stateName, timerPhrase } from "../model/describe.ts";
import { accountKind, accountLabel, nodeName, postingStep } from "../model/ids.ts";
import { formatPaise } from "../model/units.ts";
import { upperBound } from "../state/traceIndex.ts";
import type { TraceDecoder } from "../trace/decoder.ts";
import type { PaymentFacts } from "./facts.ts";
import type { SendTrips } from "./trips.ts";
import type { Car, Deadline } from "./types.ts";

/** How a caption reads: plain progress, a fault, an outcome, or the violation. */
export type CaptionTone = "info" | "fault" | "outcome" | "violation";

/** The clause a caption adds after a node that resumes the payment after its restart: "bank2, back after its outage, sends". */
export const AFTER_OUTAGE = ", back after its outage,";

/** The clause a caption adds after a delivery a tombstone refuses. */
export const REFUSED = " and is refused by the tombstone";

/**
 * What the switch's COMPLETED means at CREDIT_POSTED (ADR 0024): the credit is applied and the payer's debit is
 * reserved, which only a void releases and CREDIT_POSTED never sends one, so the outcome cannot change; the debit's
 * commit and the move to COMPLETED follow.
 */
export const DECIDED = " The credit is applied, so the payment is decided: the switch reports it COMPLETED now, and the debit's commit follows.";

export interface Caption {
  /** The event the caption describes; stepping to it moves the playhead there. */
  readonly seq: number;
  readonly text: string;
  readonly tone: CaptionTone;
}

/** What a payment's captions are told from: the parts its model has built already (model.ts). */
export interface CaptionSources {
  readonly decoder: TraceDecoder;
  /** The payment's own events, in order. */
  readonly events: readonly number[];
  /** What happens to its stations while it is open (environmentOf), in order. */
  readonly environment: readonly number[];
  readonly facts: PaymentFacts | null;
  readonly trips: SendTrips;
  readonly cars: readonly Car[];
  readonly deadlines: readonly Deadline[];
}

/** "The PSP", "The switch", "bank2": the subject of a sentence. */
function actor(node: number): string {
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
 * The caption track of one payment: a caption for each of its recorded
 * events and each event of its environment that the story tells. Each
 * caption describes one recorded event; nothing here decides what the
 * protocol should do. Ordinary deliveries are left out: the arrow shows them.
 */
export function storyCaptions(src: CaptionSources): Caption[] {
  if (src.events.length === 0) return [];
  const teller = new Teller(src);
  const seqs = [...src.events, ...src.environment].sort((a, b) => a - b);
  const out: Caption[] = [];
  for (const s of seqs) {
    const c = teller.caption(s);
    if (c !== null) out.push(c);
  }
  // The last step says how the payment ends, in one sentence.
  const last = out.at(-1);
  const end = last === undefined ? null : outcome(src, last.seq);
  if (last !== undefined && end !== null) out[out.length - 1] = { ...last, text: endWith(end, last.text) };
  return out;
}

/**
 * The outcome and the last step's caption as one sentence: the caption joined on after the outcome when it is one
 * sentence itself, the outcome alone when it is more.
 */
function endWith(end: string, text: string): string {
  if (/[.!?]\s+\S/.test(text) || !text.endsWith(".")) return end;
  const clause = text.startsWith("The ") ? `the ${text.slice(4)}` : text;
  return `${end.slice(0, -1)}, and ${clause}`;
}

/**
 * The payment's outcome by event `upTo`, in one sentence: where its money is, from the postings to the payer's and
 * the payee's accounts, and the switch's last state. Null without the payment's facts.
 */
export function outcome(src: CaptionSources, upTo: number): string | null {
  const f = src.facts;
  if (f === null) return null;
  const d = src.decoder;
  // Net, what the payer has paid and the payee received: a posting moves its amount from its first account to its second.
  let paid = 0n;
  let got = 0n;
  let state = 0;
  for (const s of src.events) {
    if (s > upTo) break;
    const k = d.kind(s);
    if (k === EventKind.EvTransition && d.node(s) === NodeID.NodeSwitch) state = d.stateTo(s);
    if (k !== EventKind.EvPosting) continue;
    const a = d.amount(s);
    if (d.account(s) === f.payer) paid += a;
    if (d.account2(s) === f.payer) paid -= a;
    if (d.account2(s) === f.payee) got += a;
    if (d.account(s) === f.payee) got -= a;
  }
  const amount = inr(f.amount);
  const payer = `the payer at ${nodeName(f.remitter)}`;
  const payee = `the payee at ${nodeName(f.beneficiary)}`;
  // Money created: the violation's caption before it names the invariant, the bank and the amount.
  if (got > 0n && paid <= 0n) return "Outcome: the payer keeps the money and the payee gets it too.";
  const money = got > 0n ? `${amount} moved from ${payer} to ${payee}` : paid > 0n ? `${payer} paid ${amount} that ${payee} never got` : `no money moved and ${payer} keeps its ${amount}`;
  return `Outcome: ${money}; the switch ends at ${stateName(state)}.`;
}

class Teller {
  private readonly d: TraceDecoder;
  private readonly src: CaptionSources;
  private readonly f: PaymentFacts | null;
  private readonly restarts: number[];

  constructor(src: CaptionSources) {
    this.d = src.decoder;
    this.src = src;
    this.f = src.facts;
    this.restarts = src.environment.filter((s) => this.d.kind(s) === EventKind.EvRestart);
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

  /** Whether the sender restarted between the previous copy of this message and this one. */
  private afterRestart(s: number): boolean {
    const d = this.d;
    const prev = this.src.trips.previous(s);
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
    const events = this.src.events;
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
    const n = this.src.trips.trip(s);
    if (n > 1) {
      const lead = this.afterRestart(s) ? `${actor(from)}${AFTER_OUTAGE} sends` : `${actor(from)} sends`;
      return { seq: s, text: `${lead} the ${name} to ${object(to)} again (trip ${String(n)}).`, tone: "fault" };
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

  /** A reply in words, from what it carries (messageResult): its result or status, and the reason of a refusal. */
  private reply(s: number): string {
    const d = this.d;
    const msg = d.msg(s);
    const from = actor(d.node(s));
    const to = object(d.peer(s));
    const r = messageResult(d, s);
    const decided = this.decidedEarly(s, r.outcome) ? DECIDED : "";
    if (isNotification(d, s)) return `${from} notifies ${to} without being asked: the payment is ${r.outcome ?? "UNKNOWN"} (StatusReply notification).${decided}`;
    // A reply to a retry names the trip it answers, as the yard and the departure board do; a reply to a copy the
    // network made of a request says so, so the answers to a request and to its duplicate read apart.
    const n = this.src.trips.answers(s);
    const trip = n > 1 ? ` of trip ${String(n)}` : "";
    const name = this.answersDuplicate(s) ? `${msgName(msg)}, answering a duplicate${trip}` : n > 1 ? `${msgName(msg)}, answering trip ${String(n)}` : msgName(msg);
    if (msg === MsgKind.MsgStatusReply || msg === MsgKind.MsgClientReply) return `${from} tells ${to} the payment is ${r.outcome ?? "UNKNOWN"} (${name}).${decided}`;
    const why = r.reason === null ? "" : `, reason ${r.reason}`;
    return `${from} answers ${r.outcome ?? "NONE"}${why} (${name}).`;
  }

  /** Whether the switch reports COMPLETED at `s` while it stands at CREDIT_POSTED, before the debit's commit. */
  private decidedEarly(s: number, outcome: string | null): boolean {
    const d = this.d;
    if (d.node(s) !== NodeID.NodeSwitch || outcome !== statusNames[PaymentStatus.StatusCompleted]) return false;
    let state = 0;
    for (const e of this.src.events) {
      if (e >= s) break;
      if (d.kind(e) === EventKind.EvTransition && d.node(e) === NodeID.NodeSwitch) state = d.stateTo(e);
    }
    return state === SwitchState.SwitchCreditPosted;
  }

  /** Whether the reply sent at `s` answers a delivery the network flagged as a duplicate. */
  private answersDuplicate(s: number): boolean {
    const d = this.d;
    const deliver = d.causeSeq(s);
    return deliver >= 1 && d.kind(deliver) === EventKind.EvDeliver && (d.flags(deliver) & FlagDuplicate) !== 0;
  }

  private deliver(s: number): Caption | null {
    const d = this.d;
    const flags = d.flags(s);
    const name = msgName(d.msg(s));
    // A copy a tombstone turns back at the buffer stop says so, as the yard draws it: the refusal is the step.
    const refused = this.src.cars.some((c) => c.end === s && c.refused) ? REFUSED : "";
    if ((flags & FlagDuplicate) !== 0) return { seq: s, text: `A duplicate ${name} reaches ${object(d.node(s))}${refused}.`, tone: "fault" };
    // One word in every view: a message that later ones passed is reordered, one that only waited is delayed.
    const how = (flags & FlagReordered) !== 0 ? " reordered" : (flags & FlagDelayed) !== 0 ? " delayed" : null;
    if (how === null && refused === "") return null;
    return { seq: s, text: `The ${name} from ${object(d.peer(s))} reaches ${object(d.node(s))}${how ?? ""}${refused}.`, tone: how === null ? "info" : "fault" };
  }

  private transition(s: number): Caption {
    const d = this.d;
    const node = d.node(s);
    const to = d.stateTo(s);
    const tone = isTerminal(to) ? "outcome" : "info";
    if (node === NodeID.NodeSwitch) return { seq: s, text: `The switch moves the payment to ${stateName(to)}.${to === SwitchState.SwitchCreditPosted ? DECIDED : ""}`, tone };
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
    if (!isDeadline(kind)) return { seq: s, text: `${what}.`, tone: "info" };
    if (this.src.deadlines.find((dl) => dl.seq === s)?.stale === true) return { seq: s, text: `${what}, after the payment has moved on.`, tone: "info" };
    return { seq: s, text: `${what}${this.outstanding(s, node)}.`, tone: "fault" };
  }

  /**
   * What happened to the last request the node sent for this payment before
   * the deadline, read from its cars: still to arrive, lost every time, or
   * answered too late.
   */
  private outstanding(timer: number, node: number): string {
    let req: Car | undefined;
    for (const c of this.src.cars) if (c.from === node && c.kind === "request" && c.send < timer) req = c;
    if (req === undefined) return "";
    const sends = new Set<number>();
    let lost = 0;
    let delivered = false;
    let late = false;
    for (const c of this.src.cars) {
      if (c.from !== node || c.msgId !== req.msgId || c.msg !== req.msg) continue;
      if (c.send < timer) sends.add(c.send);
      if (c.lost) {
        if (c.end < timer) lost++;
      } else if (c.endNs !== null) {
        if (c.end < timer) delivered = true;
        else late = true;
      }
    }
    if (delivered) return "";
    if (late) return ` before the ${req.name} arrives`;
    const copies = sends.size;
    if (copies > 0 && lost === copies) return copies === 1 ? `: the ${req.name} was lost` : `: all ${String(copies)} copies of the ${req.name} were lost`;
    return `: no ${req.name} has arrived`;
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
