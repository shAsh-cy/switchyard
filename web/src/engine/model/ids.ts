import {
  AcctFunding,
  AcctHolds,
  AcctPayable,
  AcctReceivable,
  AccountKind,
  FirstCustomerAccount,
  MsgKind,
  NodeID,
  Step,
  nodeNames,
} from "../../gen/constants.ts";

// Bit layout of identifiers, from internal/core/ids.go. tools/gents does not
// export the shift widths, so they are named here once.
const ACCOUNT_BANK_SHIFT = 56n;
const ACCOUNT_NUMBER_MASK = (1n << ACCOUNT_BANK_SHIFT) - 1n;
const STEP_BITS = 8n;
const STEP_MASK = (1n << STEP_BITS) - 1n;

export function newAccountID(bank: number, number: bigint): bigint {
  return (BigInt(bank) << ACCOUNT_BANK_SHIFT) | (number & ACCOUNT_NUMBER_MASK);
}

export function accountBank(id: bigint): number {
  return Number(id >> ACCOUNT_BANK_SHIFT);
}

export function accountNumber(id: bigint): bigint {
  return id & ACCOUNT_NUMBER_MASK;
}

export function accountKind(id: bigint): AccountKind {
  const n = accountNumber(id);
  switch (n) {
    case BigInt(AcctFunding):
      return AccountKind.KindFunding;
    case BigInt(AcctHolds):
      return AccountKind.KindHolds;
    case BigInt(AcctPayable):
      return AccountKind.KindPayable;
    case BigInt(AcctReceivable):
      return AccountKind.KindReceivable;
    default:
      return n < BigInt(FirstCustomerAccount) ? AccountKind.KindReserved : AccountKind.KindCustomer;
  }
}

export function msgIDFor(txn: bigint, step: Step): bigint {
  return (txn << STEP_BITS) | BigInt(step);
}

export function msgStep(id: bigint): number {
  return Number(id & STEP_MASK);
}

export function isBank(node: number): boolean {
  return node >= NodeID.FirstBank;
}

export function nodeName(node: number): string {
  return nodeNames[node] ?? `bank${node - NodeID.FirstBank + 1}`;
}

const accountKindLabels: Record<AccountKind, string> = {
  [AccountKind.KindCustomer]: "customer",
  [AccountKind.KindFunding]: "funding",
  [AccountKind.KindHolds]: "holds",
  [AccountKind.KindPayable]: "payable",
  [AccountKind.KindReceivable]: "receivable",
  [AccountKind.KindReserved]: "reserved",
};

export function accountLabel(id: bigint): string {
  const kind = accountKind(id);
  const bank = nodeName(accountBank(id));
  if (kind === AccountKind.KindCustomer) {
    return `${bank}/${accountNumber(id).toString()}`;
  }
  return `${bank}/${accountKindLabels[kind]}`;
}

/** Ledger step of a posting, from the request kind recorded in its msg field. */
export type PostingStep = "opening" | "reserve" | "commit" | "void" | "credit";

export function postingStep(msg: number): PostingStep {
  switch (msg) {
    case MsgKind.MsgDebitReserve:
      return "reserve";
    case MsgKind.MsgDebitCommit:
      return "commit";
    case MsgKind.MsgDebitVoid:
      return "void";
    case MsgKind.MsgCredit:
      return "credit";
    default:
      return "opening";
  }
}
