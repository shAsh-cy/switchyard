import {
  FirstCustomerAccount,
  FlagDelayed,
  FlagDuplicate,
  InvariantID,
  MsgKind,
  NodeID,
  PSPState,
  PaymentStatus,
  Phase,
  Result,
  Step,
  SwitchState,
} from "../../gen/constants.ts";
import { AcctFunding } from "../../gen/constants.ts";
import { newAccountID } from "../model/ids.ts";
import { mutationBits, type MutationName, type Profile } from "../sim/params.ts";
import { StoryBuilder, fnv1a64 } from "./builder.ts";
import { PaymentScript, type PaymentSpec } from "./payment.ts";

// Every trace in this file is SYNTHETIC: scripted to follow docs/PROTOCOL.md,
// not produced by the simulator. Unit tests and the timeline benchmark use
// them; the recorder bundles real recorded traces (src/fixtures/catalog.ts).

const BANK1 = NodeID.FirstBank;
const BANK2 = NodeID.FirstBank + 1;
const BANKS = 2;
const NODES = 5;
const ACCOUNTS_PER_BANK = 4;
const OPENING_BALANCE = 2_500_000n; // 25,000.00 INR
/** One network hop in the scripted stories, in microseconds. */
const HOP = 450;

export interface StoryParams {
  readonly seed: bigint;
  readonly profile: Profile;
  readonly mutations: readonly MutationName[];
}

/**
 * Header parameters of the synthetic stories, used by unit tests. They do not
 * describe real runs; the bundled stories are recorded by
 * scripts/record-fixtures.sh.
 */
export const SYNTHETIC_PARAMS: Readonly<Record<"clean" | "timeout" | "m05", StoryParams>> = {
  clean: { seed: 1n, profile: "calm", mutations: [] },
  timeout: { seed: 2n, profile: "partitions", mutations: [] },
  m05: { seed: 3n, profile: "swarm", mutations: ["M05"] },
};

function builderFor(p: StoryParams): StoryBuilder {
  return new StoryBuilder({
    seed: p.seed,
    mutationBits: mutationBits(p.mutations),
    // The real digest hashes the encoded swarm profile; synthetic traces hash
    // the profile name instead.
    profileDigest: fnv1a64(p.profile),
    nodeCount: NODES,
    bankCount: BANKS,
  });
}

function customer(bank: number, index: number): bigint {
  return newAccountID(bank, BigInt(FirstCustomerAccount + index));
}

/** Opening balances posted from funding at time zero, and the fault phase. */
function genesis(b: StoryBuilder): void {
  b.phase(0, Phase.PhaseFault);
  for (const bank of [BANK1, BANK2]) {
    for (let i = 0; i < ACCOUNTS_PER_BANK; i++) {
      b.posting(0, null, bank, 0n, MsgKind.MsgNone, OPENING_BALANCE, newAccountID(bank, BigInt(AcctFunding)), customer(bank, i));
    }
  }
}

function closing(b: StoryBuilder, t: number, hash: bigint): void {
  b.phase(t, Phase.PhaseHeal);
  b.phase(t + 1000, Phase.PhaseQuiesce);
  b.phase(t + 2000, Phase.PhaseAudit);
  b.end(t + 2000, hash);
}

function spec(txn: bigint, payer: bigint, payee: bigint, amount: bigint): PaymentSpec {
  return { txn, payer, payee, amount, key: 0x6b00n + txn, fingerprint: 0xf100n + txn, request: 0x1000n + txn };
}

/** A payment with no faults, starting at t0 with one hop of latency `h`. */
export function cleanFlow(b: StoryBuilder, s: PaymentSpec, t0: number, h: number = HOP): number {
  const p = new PaymentScript(b, s);
  const [submitted, pay] = p.pspSubmit(t0 + h, p.clientPay(t0));
  const { statusReply, reserve } = p.switchInitiate(t0 + 2 * h, pay);
  p.pspAck(t0 + 3 * h, statusReply);
  const reserved = p.bankReserve(t0 + 3 * h + 50, reserve);
  const { credit } = p.switchReserved(t0 + 4 * h + 50, reserved);
  const [, credited] = p.bankCredit(t0 + 5 * h + 50, credit);
  const commit = p.switchCredited(t0 + 6 * h + 50, credited);
  const committed = p.bankCommit(t0 + 7 * h + 50, commit);
  p.switchCommitted(t0 + 8 * h + 50, committed);
  p.pspPoll(t0 + h + 100_000, submitted, PaymentStatus.StatusCompleted, PSPState.PSPSubmitted, h);
  return t0 + h + 100_000 + 3 * h;
}

const main = spec(1n, customer(BANK1, 0), customer(BANK2, 1), 50_000n);
const background = spec(2n, customer(BANK2, 2), customer(BANK1, 3), 120_000n);

export function cleanStory(p: StoryParams): ArrayBuffer {
  const b = builderFor(p);
  genesis(b);
  const end = cleanFlow(b, main, 1000);
  closing(b, end + 5000, 0x1c1ea9n);
  return b.finish();
}

/** Starts a payment and runs it to DEBIT_RESERVED; returns what later steps need. */
function toReserved(b: StoryBuilder, p: PaymentScript, t0: number, duplicateReserve: boolean) {
  const [submitted, pay] = p.pspSubmit(t0 + HOP, p.clientPay(t0));
  const { statusReply, reserve } = p.switchInitiate(t0 + 2 * HOP, pay);
  p.pspAck(t0 + 3 * HOP, statusReply);
  const reply = p.bankReserve(t0 + 3 * HOP + 50, reserve);
  const dupReply = duplicateReserve
    ? p.bankReplay(t0 + 3 * HOP + 400, reserve, MsgKind.MsgReserveReply, Step.StepReserve, Result.ResultReserved, FlagDuplicate)
    : null;
  const { reserved, credit } = p.switchReserved(t0 + 4 * HOP + 50, reply);
  if (dupReply !== null) {
    const d = b.deliver(t0 + 4 * HOP + 400, dupReply);
    b.ignored(t0 + 4 * HOP + 400, d, Result.ResultReserved);
  }
  return { submitted, reserved, credit };
}

export function timeoutStory(p: StoryParams): ArrayBuffer {
  const b = builderFor(p);
  genesis(b);
  cleanFlow(b, background, 300);
  const pay = new PaymentScript(b, main);
  b.partition(2_600, NodeID.NodeSwitch, BANK2);
  const { submitted, reserved, credit } = toReserved(b, pay, 1000, true);
  b.drop(3_400, credit);
  const retry1 = pay.retry(53_000, reserved, (t, c) => pay.sendCredit(t, c));
  b.drop(53_300, retry1);
  const retry2 = pay.retry(153_000, reserved, (t, c) => pay.sendCredit(t, c));
  b.drop(153_350, retry2);
  pay.pspPoll(101_400, submitted, PaymentStatus.StatusPending, PSPState.PSPSubmitted, HOP);
  const { uncertain, cancel } = pay.creditDeadline(2_003_000, reserved);
  b.drop(2_003_300, cancel);
  b.heal(2_100_000, NodeID.NodeSwitch, BANK2);
  const cancel2 = pay.retry(2_150_000, uncertain, (t, c) => pay.sendCancel(t, c));
  const cancelled = pay.bankCancelUnseen(2_150_000 + HOP, cancel2, true);
  const voidReq = pay.switchCancelled(2_150_000 + 2 * HOP, cancelled);
  const voided = pay.bankVoid(2_150_000 + 3 * HOP, voidReq);
  pay.switchVoided(2_150_000 + 4 * HOP, voided);
  const pending = pay.clientDeadline(3_001_000 + HOP, submitted, HOP);
  pay.pspPoll(3_101_400, pending, PaymentStatus.StatusReversed, PSPState.PSPPending, HOP);
  closing(b, 3_200_000, 0x7e5e45n);
  return b.finish();
}

export function m05Story(p: StoryParams): ArrayBuffer {
  const b = builderFor(p);
  genesis(b);
  cleanFlow(b, background, 300);
  const pay = new PaymentScript(b, main);
  const { submitted, reserved, credit } = toReserved(b, pay, 1000, false);
  const retry1 = pay.retry(53_000, reserved, (t, c) => pay.sendCredit(t, c));
  b.drop(53_400, retry1);
  pay.pspPoll(101_400, submitted, PaymentStatus.StatusPending, PSPState.PSPSubmitted, HOP);
  b.crash(900_000, BANK1);
  b.restart(1_150_000, BANK1);
  const { cancel } = pay.creditDeadline(2_003_000, reserved);
  const cancelled = pay.bankCancelUnseen(2_003_000 + HOP, cancel, false);
  const voidReq = pay.switchCancelled(2_003_000 + 2 * HOP, cancelled);
  const voided = pay.bankVoid(2_003_000 + 3 * HOP, voidReq);
  pay.switchVoided(2_003_000 + 4 * HOP, voided);
  const creditPosting = pay.bankCreditPosting(2_400_000, credit, FlagDelayed);
  b.violation(2_400_000, creditPosting, BANK2, main.txn, main.amount, InvariantID.InvI3);
  b.end(2_400_000, 0x0b5e55edn);
  return b.finish();
}

/**
 * A long synthetic trace for benchmarks: `payments` overlapping clean
 * payments with periodic drops and retries, duplicates, crashes, and
 * partitions. About 37 events per payment.
 */
export function benchmarkTrace(payments: number): ArrayBuffer {
  const b = builderFor({ seed: 99n, profile: "swarm", mutations: [] });
  genesis(b);
  let t = 1000;
  for (let i = 0; i < payments; i++) {
    const txn = BigInt(i + 1);
    const fromBank = i % 2 === 0 ? BANK1 : BANK2;
    const toBank = fromBank === BANK1 ? BANK2 : BANK1;
    const s = spec(txn, customer(fromBank, i % ACCOUNTS_PER_BANK), customer(toBank, (i + 1) % ACCOUNTS_PER_BANK), BigInt(100 + (i % 50)));
    if (i % 7 === 3) {
      lossyFlow(b, s, t);
    } else {
      cleanFlow(b, s, t, 300);
    }
    if (i % 200 === 100) {
      b.crash(t + 100, NodeID.NodePSP);
      b.restart(t + 900, NodeID.NodePSP);
    }
    if (i % 300 === 150) {
      b.partition(t + 50, NodeID.NodePSP, NodeID.NodeSwitch, true);
      b.heal(t + 2000, NodeID.NodePSP, NodeID.NodeSwitch);
    }
    t += 1500;
  }
  closing(b, t + 200_000, 0n);
  return b.finish();
}

/** A payment whose first Credit is dropped and whose reserve is duplicated. */
function lossyFlow(b: StoryBuilder, s: PaymentSpec, t0: number): void {
  const p = new PaymentScript(b, s);
  const { submitted, reserved, credit } = toReserved(b, p, t0, true);
  b.drop(t0 + 2_000, credit);
  const retry = p.retry(t0 + 50_000, reserved, (t, c) => p.sendCredit(t, c));
  const [, credited] = p.bankCredit(t0 + 50_400, retry, FlagDelayed);
  const commit = p.switchCredited(t0 + 50_800, credited, SwitchState.SwitchDebitReserved);
  const committed = p.bankCommit(t0 + 51_200, commit);
  p.switchCommitted(t0 + 51_600, committed);
  p.pspPoll(t0 + 100_400, submitted, PaymentStatus.StatusCompleted, PSPState.PSPSubmitted, 300);
}
