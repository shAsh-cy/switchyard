import {
  CreditState,
  DebitState,
  EventKind,
  MsgKind,
  NodeID,
  PSPState,
  SwitchState,
} from "../../gen/constants.ts";
import type { TraceDecoder } from "../trace/decoder.ts";
import { AccountKind } from "../../gen/constants.ts";
import { accountBank, accountKind, postingStep, type PostingStep } from "../model/ids.ts";

const debitStates = new Set<number>(Object.values(DebitState).filter((v) => v !== 0));
const creditStates = new Set<number>(Object.values(CreditState).filter((v) => v !== 0));
const pspStates = new Set<number>(Object.values(PSPState).filter((v) => v !== 0));
const switchStates = new Set<number>(Object.values(SwitchState).filter((v) => v !== 0));

/** What the trace has shown so far about one transaction. */
export interface TxnView {
  readonly txn: bigint;
  switchState: number;
  pspState: number;
  debitState: number;
  creditState: number;
  amount: bigint;
  payer: bigint;
  payee: bigint;
  /** NodeID of the payer's bank, 0 until known. */
  remitter: number;
  /** NodeID of the payee's bank, 0 until known. */
  beneficiary: number;
  /** Sequence number of the first posting per step, 0 if none yet. */
  postings: Record<Exclude<PostingStep, "opening">, number>;
  /** Count of postings per step, to show a double apply. */
  postingCounts: Record<Exclude<PostingStep, "opening">, number>;
  /** Sequence numbers of this transaction's switch transitions, in order. */
  transitions: number[];
}

export interface ViolationRecord {
  readonly seq: number;
  readonly invariant: number;
  readonly node: number;
  readonly txn: bigint;
  readonly amount: bigint;
}

/**
 * The state of the world as observed by the trace after applying events
 * 1..seq. It folds recorded events only and makes no protocol decisions: the
 * simulator has already made them.
 */
export class ReplayState {
  seq = 0;
  phase = 0;
  readonly balances = new Map<bigint, bigint>();
  /** Opening balances per bank: the initial total that I1 and I7 refer to. */
  readonly initial = new Map<number, bigint>();
  readonly txns = new Map<bigint, TxnView>();
  readonly violations: ViolationRecord[] = [];
  readonly down = new Set<number>();
  readonly partitions = new Set<string>();

  clone(): ReplayState {
    const c = new ReplayState();
    c.seq = this.seq;
    c.phase = this.phase;
    for (const [k, v] of this.balances) c.balances.set(k, v);
    for (const [k, v] of this.initial) c.initial.set(k, v);
    for (const [k, t] of this.txns) {
      c.txns.set(k, {
        ...t,
        postings: { ...t.postings },
        postingCounts: { ...t.postingCounts },
        transitions: [...t.transitions],
      });
    }
    c.violations.push(...this.violations);
    for (const n of this.down) c.down.add(n);
    for (const p of this.partitions) c.partitions.add(p);
    return c;
  }

  txn(id: bigint): TxnView {
    let t = this.txns.get(id);
    if (t === undefined) {
      t = {
        txn: id,
        switchState: 0,
        pspState: 0,
        debitState: 0,
        creditState: 0,
        amount: 0n,
        payer: 0n,
        payee: 0n,
        remitter: 0,
        beneficiary: 0,
        postings: { reserve: 0, commit: 0, void: 0, credit: 0 },
        postingCounts: { reserve: 0, commit: 0, void: 0, credit: 0 },
        transitions: [],
      };
      this.txns.set(id, t);
    }
    return t;
  }

  /** Applies event seq, which must be this.seq + 1. */
  apply(d: TraceDecoder, seq: number): void {
    if (seq !== this.seq + 1) {
      throw new RangeError(`apply ${seq} after ${this.seq}`);
    }
    this.seq = seq;
    switch (d.kind(seq)) {
      case EventKind.EvPosting:
        this.applyPosting(d, seq);
        break;
      case EventKind.EvTransition:
        this.applyTransition(d, seq);
        break;
      case EventKind.EvSend:
        this.applySend(d, seq);
        break;
      case EventKind.EvCrash:
        this.down.add(d.node(seq));
        break;
      case EventKind.EvRestart:
        this.down.delete(d.node(seq));
        break;
      case EventKind.EvPartition:
        this.partitions.add(partitionKey(d.node(seq), d.peer(seq)));
        break;
      case EventKind.EvHeal:
        this.partitions.delete(partitionKey(d.node(seq), d.peer(seq)));
        break;
      case EventKind.EvPhase:
        this.phase = d.result(seq);
        break;
      case EventKind.EvViolation:
        this.violations.push({
          seq,
          invariant: d.result(seq),
          node: d.node(seq),
          txn: d.txn(seq),
          amount: d.amount(seq),
        });
        break;
      default:
        break;
    }
  }

  private applyPosting(d: TraceDecoder, seq: number): void {
    const from = d.account(seq);
    const to = d.account2(seq);
    const amount = d.amount(seq);
    this.balances.set(from, (this.balances.get(from) ?? 0n) - amount);
    this.balances.set(to, (this.balances.get(to) ?? 0n) + amount);
    const step = postingStep(d.msg(seq));
    if (step === "opening") {
      const bank = d.node(seq);
      this.initial.set(bank, (this.initial.get(bank) ?? 0n) + amount);
      return;
    }
    const t = this.txn(d.txn(seq));
    if (t.postings[step] === 0) {
      t.postings[step] = seq;
    }
    t.postingCounts[step]++;
  }

  private applyTransition(d: TraceDecoder, seq: number): void {
    const to = d.stateTo(seq);
    const t = this.txn(d.txn(seq));
    const node = d.node(seq);
    if (node === NodeID.NodeSwitch && switchStates.has(to)) {
      t.switchState = to;
      t.transitions.push(seq);
    } else if (node === NodeID.NodePSP && pspStates.has(to)) {
      t.pspState = to;
    } else if (debitStates.has(to)) {
      t.debitState = to;
    } else if (creditStates.has(to)) {
      t.creditState = to;
    }
  }

  private applySend(d: TraceDecoder, seq: number): void {
    if (d.msg(seq) !== MsgKind.MsgPay) {
      return;
    }
    const t = this.txn(d.txn(seq));
    t.amount = d.amount(seq);
    t.payer = d.account(seq);
    t.payee = d.account2(seq);
    t.remitter = accountBank(t.payer);
    t.beneficiary = accountBank(t.payee);
  }
}

export function partitionKey(from: number, to: number): string {
  return `${from}>${to}`;
}

export interface BankLedger {
  readonly bank: number;
  readonly initial: bigint;
  readonly customer: bigint;
  readonly holds: bigint;
  readonly payable: bigint;
  readonly receivable: bigint;
  /** Sum of every account including funding. Zero unless I1 is broken. */
  readonly trialBalance: bigint;
}

export interface LedgerSummary {
  readonly banks: readonly BankLedger[];
  readonly initial: bigint;
  readonly customer: bigint;
  readonly holds: bigint;
  readonly payable: bigint;
  readonly receivable: bigint;
  /** Customer money plus holds minus the initial total. */
  readonly customerDrift: bigint;
  /** Payables plus receivables (receivables are negative). */
  readonly settlementGap: bigint;
  readonly trialBalance: bigint;
}

/** Aggregates balances per bank for the conservation meter (I1 and I7). */
export function summarizeLedger(state: ReplayState): LedgerSummary {
  const per = new Map<number, { customer: bigint; holds: bigint; payable: bigint; receivable: bigint; trial: bigint }>();
  const row = (bank: number) => {
    let r = per.get(bank);
    if (r === undefined) {
      r = { customer: 0n, holds: 0n, payable: 0n, receivable: 0n, trial: 0n };
      per.set(bank, r);
    }
    return r;
  };
  for (const bank of state.initial.keys()) row(bank);
  for (const [account, balance] of state.balances) {
    const r = row(accountBank(account));
    r.trial += balance;
    switch (accountKind(account)) {
      case AccountKind.KindCustomer:
        r.customer += balance;
        break;
      case AccountKind.KindHolds:
        r.holds += balance;
        break;
      case AccountKind.KindPayable:
        r.payable += balance;
        break;
      case AccountKind.KindReceivable:
        r.receivable += balance;
        break;
      default:
        break;
    }
  }
  const banks = [...per.entries()]
    .sort(([a], [b]) => a - b)
    .map(([bank, r]) => ({
      bank,
      initial: state.initial.get(bank) ?? 0n,
      customer: r.customer,
      holds: r.holds,
      payable: r.payable,
      receivable: r.receivable,
      trialBalance: r.trial,
    }));
  const sum = (f: (b: BankLedger) => bigint) => banks.reduce((acc, b) => acc + f(b), 0n);
  const initial = sum((b) => b.initial);
  const customer = sum((b) => b.customer);
  const holds = sum((b) => b.holds);
  const payable = sum((b) => b.payable);
  const receivable = sum((b) => b.receivable);
  return {
    banks,
    initial,
    customer,
    holds,
    payable,
    receivable,
    customerDrift: customer + holds - initial,
    settlementGap: payable + receivable,
    trialBalance: sum((b) => b.trialBalance),
  };
}
