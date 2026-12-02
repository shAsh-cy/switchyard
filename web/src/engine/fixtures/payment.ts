import {
  AcctHolds,
  AcctPayable,
  AcctReceivable,
  CreditState,
  DebitState,
  MsgKind,
  NodeID,
  PSPState,
  PaymentStatus,
  Result,
  Step,
  SwitchState,
  TimerKind,
} from "../../gen/constants.ts";
import { accountBank, msgIDFor, newAccountID } from "../model/ids.ts";
import type { Ref, StoryBuilder } from "./builder.ts";

export interface PaymentSpec {
  readonly txn: bigint;
  readonly payer: bigint;
  readonly payee: bigint;
  readonly amount: bigint;
  /** Client idempotency key and request fingerprint. */
  readonly key: bigint;
  readonly fingerprint: bigint;
  /** Client request id, used as the msg_id of client messages. */
  readonly request: bigint;
}

const PSP = NodeID.NodePSP;
const SWITCH = NodeID.NodeSwitch;
const CLIENT = NodeID.NodeClient;

/**
 * Scripts the messages, postings, and transitions of one payment, one hop at
 * a time, following the tables in docs/PROTOCOL.md. Each method records what
 * happens when one actor handles one input; the story decides timing and
 * faults.
 */
export class PaymentScript {
  readonly spec: PaymentSpec;
  readonly remitter: number;
  readonly beneficiary: number;
  private readonly b: StoryBuilder;

  constructor(b: StoryBuilder, spec: PaymentSpec) {
    this.b = b;
    this.spec = spec;
    this.remitter = accountBank(spec.payer);
    this.beneficiary = accountBank(spec.payee);
  }

  private msg(step: Step): bigint {
    return msgIDFor(this.spec.txn, step);
  }

  private payFields() {
    const s = this.spec;
    return { txn: s.txn, amount: s.amount, account: s.payer, account2: s.payee };
  }

  /** Client sends ClientPay; returns the send. */
  clientPay(t: number): Ref {
    const s = this.spec;
    return this.b.send(t, null, CLIENT, PSP, MsgKind.MsgClientPay, {
      msgId: s.request,
      amount: s.amount,
      account: s.key,
      account2: s.fingerprint,
    });
  }

  /** PSP accepts a new key: PSP_SUBMITTED, sends Pay. Returns [submitted, pay]. */
  pspSubmit(t: number, clientPay: Ref): [Ref, Ref] {
    const d = this.b.deliver(t, clientPay);
    const submitted = this.b.transition(t, d, PSP, this.spec.txn, PSPState.PSPNone, PSPState.PSPSubmitted);
    const pay = this.b.send(t, d, PSP, SWITCH, MsgKind.MsgPay, { msgId: this.msg(Step.StepPay), ...this.payFields() });
    return [submitted, pay];
  }

  /** Switch sees a new Pay: INITIATED, replies PENDING, sends DebitReserve. */
  switchInitiate(t: number, pay: Ref): { initiated: Ref; statusReply: Ref; reserve: Ref } {
    const d = this.b.deliver(t, pay);
    const initiated = this.b.transition(t, d, SWITCH, this.spec.txn, SwitchState.SwitchNone, SwitchState.SwitchInitiated);
    const statusReply = this.b.send(t, d, SWITCH, PSP, MsgKind.MsgStatusReply, {
      txn: this.spec.txn,
      msgId: this.msg(Step.StepPay),
      status: PaymentStatus.StatusPending,
    });
    const reserve = this.b.send(t, d, SWITCH, this.remitter, MsgKind.MsgDebitReserve, {
      msgId: this.msg(Step.StepReserve),
      ...this.payFields(),
    });
    return { initiated, statusReply, reserve };
  }

  /** Remitter reserves funds and replies RESERVED. Returns the reply. */
  bankReserve(t: number, reserve: Ref, flags = 0): Ref {
    const d = this.b.deliver(t, reserve, flags);
    const p = this.b.posting(t, d, this.remitter, this.spec.txn, MsgKind.MsgDebitReserve, this.spec.amount, this.spec.payer, newAccountID(this.remitter, BigInt(AcctHolds)));
    const tr = this.b.transition(t, p, this.remitter, this.spec.txn, DebitState.DebitNone, DebitState.DebitReserved);
    return this.reply(t, tr, this.remitter, MsgKind.MsgReserveReply, Step.StepReserve, Result.ResultReserved);
  }

  /** A duplicate request answered from the bank's inbox. Returns the reply. */
  bankReplay(t: number, request: Ref, kind: number, step: Step, result: number, flags: number): Ref {
    const d = this.b.deliver(t, request, flags);
    const node = this.nodeOfRequest(kind);
    return this.reply(t, d, node, kind, step, result);
  }

  private nodeOfRequest(replyKind: number): number {
    return replyKind === MsgKind.MsgCreditReply || replyKind === MsgKind.MsgCancelReply ? this.beneficiary : this.remitter;
  }

  private reply(t: number, cause: Ref, from: number, kind: number, step: Step, result: number): Ref {
    const carriesAmount = kind === MsgKind.MsgReserveReply || kind === MsgKind.MsgCreditReply;
    return this.b.send(t, cause, from, SWITCH, kind, {
      txn: this.spec.txn,
      msgId: this.msg(step),
      amount: carriesAmount ? this.spec.amount : 0n,
      result,
    });
  }

  /** Switch accepts RESERVED: DEBIT_RESERVED, sends Credit. */
  switchReserved(t: number, reply: Ref): { reserved: Ref; credit: Ref } {
    const d = this.b.deliver(t, reply);
    const reserved = this.b.transition(t, d, SWITCH, this.spec.txn, SwitchState.SwitchInitiated, SwitchState.SwitchDebitReserved);
    const credit = this.sendCredit(t, d);
    return { reserved, credit };
  }

  /** Switch sends (or re-sends) the Credit request. */
  sendCredit(t: number, cause: Ref): Ref {
    return this.b.send(t, cause, SWITCH, this.beneficiary, MsgKind.MsgCredit, { msgId: this.msg(Step.StepCredit), ...this.payFields() });
  }

  /** Beneficiary applies the credit. Returns [posting, reply]. */
  bankCredit(t: number, credit: Ref, flags = 0): [Ref, Ref] {
    const p = this.bankCreditPosting(t, credit, flags);
    const tr = this.b.transition(t, p, this.beneficiary, this.spec.txn, CreditState.CreditNone, CreditState.CreditApplied);
    return [p, this.reply(t, tr, this.beneficiary, MsgKind.MsgCreditReply, Step.StepCredit, Result.ResultCredited)];
  }

  /**
   * Delivery of a Credit and its posting only. A run that stops on a
   * violation detected at the posting records nothing after it.
   */
  bankCreditPosting(t: number, credit: Ref, flags = 0): Ref {
    const d = this.b.deliver(t, credit, flags);
    return this.b.posting(t, d, this.beneficiary, this.spec.txn, MsgKind.MsgCredit, this.spec.amount, newAccountID(this.beneficiary, BigInt(AcctReceivable)), this.spec.payee);
  }

  /** Switch accepts CREDITED: CREDIT_POSTED, sends DebitCommit. */
  switchCredited(t: number, reply: Ref, from: number = SwitchState.SwitchDebitReserved): Ref {
    const d = this.b.deliver(t, reply);
    this.b.transition(t, d, SWITCH, this.spec.txn, from, SwitchState.SwitchCreditPosted);
    return this.b.send(t, d, SWITCH, this.remitter, MsgKind.MsgDebitCommit, { txn: this.spec.txn, msgId: this.msg(Step.StepCommit) });
  }

  bankCommit(t: number, commit: Ref): Ref {
    const d = this.b.deliver(t, commit);
    const p = this.b.posting(t, d, this.remitter, this.spec.txn, MsgKind.MsgDebitCommit, this.spec.amount, newAccountID(this.remitter, BigInt(AcctHolds)), newAccountID(this.remitter, BigInt(AcctPayable)));
    const tr = this.b.transition(t, p, this.remitter, this.spec.txn, DebitState.DebitReserved, DebitState.DebitCommitted);
    return this.reply(t, tr, this.remitter, MsgKind.MsgCommitReply, Step.StepCommit, Result.ResultCommitted);
  }

  switchCommitted(t: number, reply: Ref): Ref {
    const d = this.b.deliver(t, reply);
    return this.b.transition(t, d, SWITCH, this.spec.txn, SwitchState.SwitchCreditPosted, SwitchState.SwitchCompleted);
  }

  /** Credit deadline fires: CREDIT_UNCERTAIN, sends CreditCancel. */
  creditDeadline(t: number, armedBy: Ref): { uncertain: Ref; cancel: Ref } {
    const timer = this.b.timer(t, armedBy, SWITCH, this.spec.txn, TimerKind.TimerCreditDeadline);
    const uncertain = this.b.transition(t, timer, SWITCH, this.spec.txn, SwitchState.SwitchDebitReserved, SwitchState.SwitchCreditUncertain);
    return { uncertain, cancel: this.sendCancel(t, timer) };
  }

  sendCancel(t: number, cause: Ref): Ref {
    return this.b.send(t, cause, SWITCH, this.beneficiary, MsgKind.MsgCreditCancel, { txn: this.spec.txn, msgId: this.msg(Step.StepCancel) });
  }

  /** Switch retry timer fires and re-sends the outstanding request. */
  retry(t: number, armedBy: Ref, resend: (t: number, cause: Ref) => Ref): Ref {
    const timer = this.b.timer(t, armedBy, SWITCH, this.spec.txn, TimerKind.TimerRetry);
    return resend(t, timer);
  }

  /**
   * Beneficiary answers CreditCancel for an unseen transaction. With
   * `tombstone` false this records the M05 behaviour: no CREDIT_CANCELLED.
   */
  bankCancelUnseen(t: number, cancel: Ref, tombstone: boolean): Ref {
    const d = this.b.deliver(t, cancel);
    const cause = tombstone
      ? this.b.transition(t, d, this.beneficiary, this.spec.txn, CreditState.CreditNone, CreditState.CreditCancelled)
      : d;
    return this.reply(t, cause, this.beneficiary, MsgKind.MsgCancelReply, Step.StepCancel, Result.ResultCancelled);
  }

  /** Switch accepts CANCELLED: REVERSAL_PENDING, sends DebitVoid. */
  switchCancelled(t: number, reply: Ref): Ref {
    const d = this.b.deliver(t, reply);
    this.b.transition(t, d, SWITCH, this.spec.txn, SwitchState.SwitchCreditUncertain, SwitchState.SwitchReversalPending);
    return this.b.send(t, d, SWITCH, this.remitter, MsgKind.MsgDebitVoid, { txn: this.spec.txn, msgId: this.msg(Step.StepVoid) });
  }

  bankVoid(t: number, voidReq: Ref): Ref {
    const d = this.b.deliver(t, voidReq);
    const p = this.b.posting(t, d, this.remitter, this.spec.txn, MsgKind.MsgDebitVoid, this.spec.amount, newAccountID(this.remitter, BigInt(AcctHolds)), this.spec.payer);
    const tr = this.b.transition(t, p, this.remitter, this.spec.txn, DebitState.DebitReserved, DebitState.DebitVoided);
    return this.reply(t, tr, this.remitter, MsgKind.MsgVoidReply, Step.StepVoid, Result.ResultVoided);
  }

  switchVoided(t: number, reply: Ref): Ref {
    const d = this.b.deliver(t, reply);
    return this.b.transition(t, d, SWITCH, this.spec.txn, SwitchState.SwitchReversalPending, SwitchState.SwitchReversed);
  }

  /** PSP acknowledges a StatusReply(PENDING). */
  pspAck(t: number, statusReply: Ref): Ref {
    return this.b.deliver(t, statusReply);
  }

  /**
   * PSP status poll round trip. With a terminal status the PSP moves to the
   * matching state and replies to the client. Latency is per hop.
   */
  pspPoll(t: number, armedBy: Ref, status: number, pspFrom: number, latency: number): Ref {
    const timer = this.b.timer(t, armedBy, PSP, this.spec.txn, TimerKind.TimerStatusPoll);
    const req = this.b.send(t, timer, PSP, SWITCH, MsgKind.MsgStatus, { txn: this.spec.txn, msgId: this.msg(Step.StepStatus) });
    const sd = this.b.deliver(t + latency, req);
    const rep = this.b.send(t + latency, sd, SWITCH, PSP, MsgKind.MsgStatusReply, { txn: this.spec.txn, msgId: this.msg(Step.StepStatus), status });
    const pd = this.b.deliver(t + 2 * latency, rep);
    const terminal = pspStateFor(status);
    if (terminal === null) {
      return pd;
    }
    const tr = this.b.transition(t + 2 * latency, pd, PSP, this.spec.txn, pspFrom, terminal);
    return this.clientReply(t + 2 * latency, tr, status, latency);
  }

  /** PSP client deadline: PSP_PENDING and a PENDING reply to the client. */
  clientDeadline(t: number, armedBy: Ref, latency: number): Ref {
    const timer = this.b.timer(t, armedBy, PSP, this.spec.txn, TimerKind.TimerClientDeadline);
    const tr = this.b.transition(t, timer, PSP, this.spec.txn, PSPState.PSPSubmitted, PSPState.PSPPending);
    this.clientReply(t, tr, PaymentStatus.StatusPending, latency);
    return tr;
  }

  private clientReply(t: number, cause: Ref, status: number, latency: number): Ref {
    const s = this.spec;
    const reply = this.b.send(t, cause, PSP, CLIENT, MsgKind.MsgClientReply, {
      txn: s.txn,
      msgId: s.request,
      account: s.key,
      account2: s.fingerprint,
      status,
    });
    return this.b.deliver(t + latency, reply);
  }
}

function pspStateFor(status: number): number | null {
  switch (status) {
    case PaymentStatus.StatusCompleted:
      return PSPState.PSPCompleted;
    case PaymentStatus.StatusFailed:
      return PSPState.PSPFailed;
    case PaymentStatus.StatusReversed:
      return PSPState.PSPReversed;
    default:
      return null;
  }
}
