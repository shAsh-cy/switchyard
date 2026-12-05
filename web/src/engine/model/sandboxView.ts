import { curlDisplay, curlFor, failed, type AccountSummary, type LoggedCall, type Payment, type Scenario, type SwitchStateName } from "../api/sandbox.ts";
import { formatPaise } from "./units.ts";

/**
 * View models of the sandbox page: the payment's exchange as a time-ordered
 * sequence, the curl log, and account labels. The API returns, per payment,
 * the switch's transitions with their time and cause (the message or timer
 * that caused each); it returns no record of the requests the switch sent,
 * so the sequence shows only what the switch received.
 */

/** What caused a transition, parsed from its cause text ("ReserveReply RESERVED from bank1", "timer CreditDeadline"). */
export type Cause =
  | { readonly kind: "message"; readonly label: string; readonly from: string }
  | { readonly kind: "timer"; readonly label: string }
  | { readonly kind: "other"; readonly label: string };

export function parseCause(cause: string | undefined): Cause | null {
  if (cause === undefined || cause.trim() === "") return null;
  const text = cause.trim();
  const timer = /^timer\s+(.+)$/.exec(text);
  if (timer !== null) return { kind: "timer", label: timer[1] ?? text };
  const msg = /^(.+?)\s+from\s+([a-z][a-z0-9]*)$/.exec(text);
  if (msg !== null) return { kind: "message", label: msg[1] ?? text, from: msg[2] ?? "" };
  return { kind: "other", label: text };
}

export interface SequenceRow {
  readonly state: SwitchStateName;
  /** Milliseconds since the payment was created. */
  readonly ms: number;
  readonly cause: Cause | null;
}

export interface PaymentSequence {
  /** psp, switch, then the banks in name order. */
  readonly lanes: readonly string[];
  readonly rows: readonly SequenceRow[];
}

const bankOf = (accounts: readonly AccountSummary[], id: string) => accounts.find((a) => a.id === id)?.bank;

/** The payment's transitions in time order, with the lanes they involve: the PSP, the switch, the payer's and payee's banks, and any other sender. */
export function paymentSequence(p: Payment, accounts: readonly AccountSummary[]): PaymentSequence {
  const created = Date.parse(p.created_at);
  const rows = p.transitions
    .map((t, i) => ({ i, row: { state: t.state, ms: Math.max(0, Date.parse(t.at) - created), cause: parseCause(t.cause) } }))
    .sort((a, b) => a.row.ms - b.row.ms || a.i - b.i)
    .map((x) => x.row);
  const banks = new Set<string>();
  for (const id of [p.payer, p.payee]) {
    const b = bankOf(accounts, id);
    if (b !== undefined) banks.add(b);
  }
  for (const r of rows) {
    if (r.cause?.kind === "message" && r.cause.from !== "psp" && r.cause.from !== "switch") banks.add(r.cause.from);
  }
  return { lanes: ["psp", "switch", ...[...banks].sort()], rows };
}

/** A timer's API name in the recorder's words: "CreditDeadline" is "credit deadline". */
export function timerWords(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
}

/** "+0 ms", "+12 ms", "+2.00 s". */
export function formatOffset(ms: number): string {
  if (!Number.isFinite(ms) || ms < 1) return "+0 ms";
  return ms < 1000 ? `+${String(Math.round(ms))} ms` : `+${(ms / 1000).toFixed(2)} s`;
}

export interface CurlEntry {
  /** The command on one line, for comparing calls. */
  readonly command: string;
  /** The command as shown and copied: long ones broken into lines with backslash continuations. */
  readonly display: string;
  /** Consecutive identical calls with the same outcome shown once. */
  readonly count: number;
  /** The latest payment request, shown first whatever came after it. */
  readonly pinned: boolean;
  /** The server refused the call (HTTP 4xx or 5xx) or never answered. */
  readonly rejected: boolean;
  /** The HTTP status, null when no answer came, absent while in flight. */
  readonly status?: number | null;
}

/**
 * The curl log, newest first, with runs of identical commands collapsed and
 * the latest payment POST moved to the top, since it is the request the
 * reader just made; the account reads that follow it would push it away.
 * Health checks are left out: the page makes them to watch the connection,
 * they are not calls of the sandbox, and the connection status reports them.
 */
export function curlLog(calls: readonly LoggedCall[]): CurlEntry[] {
  const newest = [...calls].filter((c) => !new URL(c.url).pathname.endsWith("/healthz")).reverse();
  const pinIndex = newest.findIndex((c) => c.method === "POST" && new URL(c.url).pathname.endsWith("/v1/payments"));
  const pinned = pinIndex < 0 ? null : newest[pinIndex];
  const rest = pinIndex < 0 ? newest : newest.filter((_, i) => i !== pinIndex);
  const entry = (c: LoggedCall, isPinned: boolean): CurlEntry => {
    const e = { command: curlFor(c), display: curlDisplay(c), count: 1, pinned: isPinned, rejected: failed(c) };
    return c.status === undefined ? e : { ...e, status: c.status };
  };
  const out: CurlEntry[] = pinned === null || pinned === undefined ? [] : [entry(pinned, true)];
  for (const c of rest) {
    const e = entry(c, false);
    const last = out.at(-1);
    if (last !== undefined && !last.pinned && last.command === e.command && last.status === e.status) out[out.length - 1] = { ...last, count: last.count + 1 };
    else out.push(e);
  }
  return out;
}

/**
 * What each scenario does, in words, for the picker and the payment header;
 * the API's identifier is shown beside it. A Record over the generated
 * Scenario type, so a scenario added to api/openapi.yaml fails the typecheck
 * until it has a name here.
 */
export const scenarioNames: Readonly<Record<Scenario, string>> = {
  none: "Normal payment",
  beneficiary_declines: "Payee bank declines",
  credit_timeout: "Credit times out",
  credit_result_lost: "Credit reply lost",
};

/** "bank1 savings": the label, with the bank only when the label does not already name it. */
export function accountLabel(a: AccountSummary): string {
  return a.label.startsWith(a.bank) ? a.label : `${a.bank} ${a.label}`;
}

/** "bank1 savings (9,500.00)": the account's label and its available balance. */
export function accountOption(a: AccountSummary): string {
  return `${accountLabel(a)} (${formatPaise(BigInt(a.available))})`;
}

/** The first account in another bank than the payer's, so the default payment crosses banks. */
export function defaultPayee(accounts: readonly AccountSummary[], payer: string): string {
  const bank = bankOf(accounts, payer);
  return (accounts.find((a) => a.id !== payer && a.bank !== bank) ?? accounts.find((a) => a.id !== payer))?.id ?? "";
}

/** A server message as a sentence: capitalised, ending in a full stop. */
export function sentence(text: string): string {
  const t = text.trim();
  if (t === "") return t;
  const s = t.charAt(0).toUpperCase() + t.slice(1);
  return /[.!?]$/.test(s) ? s : `${s}.`;
}
