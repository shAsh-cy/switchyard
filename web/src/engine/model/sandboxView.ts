import { curlDisplay, curlFor, failed, type AccountSummary, type ApiCall, type LoggedCall, type Payment, type Scenario, type SwitchStateName } from "../api/sandbox.ts";
import { Paise, msgKindNames } from "../../gen/constants.ts";
import { isReply } from "./describe.ts";
import { formatPaise } from "./units.ts";

/**
 * View models of the sandbox page: the payment's exchange as a time-ordered
 * sequence, the curl log, and account labels. The API returns, per payment,
 * the switch's transitions with their time and cause (the message or timer
 * that caused each); it returns no record of the requests the switch sent,
 * so each reply's request is inferred from the reply's kind and marked so.
 */

/** What caused a transition, parsed from its cause text ("ReserveReply RESERVED from bank1", "timer CreditDeadline"). */
export type Cause =
  /** reply: the message's kind answers a request (isReply), so it is drawn dashed. */
  | { readonly kind: "message"; readonly label: string; readonly from: string; readonly reply: boolean }
  | { readonly kind: "timer"; readonly label: string }
  | { readonly kind: "other"; readonly label: string };

export function parseCause(cause: string | undefined): Cause | null {
  if (cause === undefined || cause.trim() === "") return null;
  const text = cause.trim();
  const timer = /^timer\s+(.+)$/.exec(text);
  if (timer !== null) return { kind: "timer", label: timer[1] ?? text };
  const msg = /^(.+?)\s+from\s+([a-z][a-z0-9]*)$/.exec(text);
  if (msg !== null) {
    const label = msg[1] ?? text;
    const kind = kindOf(label);
    return { kind: "message", label, from: msg[2] ?? "", reply: kind !== undefined && isReply(kind) };
  }
  return { kind: "other", label: text };
}

/** Message kind codes by name, from the generated table. */
const kindByName = new Map(Object.entries(msgKindNames).map(([k, name]) => [name, Number(k)]));

/** The message kind a cause label names first ("ReserveReply RESERVED" is ReserveReply), or undefined for no kind. */
function kindOf(label: string): number | undefined {
  return kindByName.get(label.split(/\s/, 1)[0] ?? "");
}

/** A request the switch must have sent for a reply to arrive: the API does not report it. */
export interface InferredRequest {
  /** The request's message name, "DebitReserve" for a ReserveReply. */
  readonly label: string;
  /** The lane the request went to: the reply's sender. */
  readonly to: string;
}

export interface SequenceRow {
  readonly state: SwitchStateName;
  /** Milliseconds since the payment was created, to the microsecond. */
  readonly ms: number;
  readonly cause: Cause | null;
  /** The request that the cause, a reply, answers. */
  readonly inferred: InferredRequest | null;
}

export interface PaymentSequence {
  /** psp, switch, then the banks in name order. */
  readonly lanes: readonly string[];
  readonly rows: readonly SequenceRow[];
  /** Whether every row has the same time, so a time column would say nothing. */
  readonly sameTime: boolean;
}

const bankOf = (accounts: readonly AccountSummary[], id: string) => accounts.find((a) => a.id === id)?.bank;

/**
 * The request a reply answers. In the generated message kinds each reply's
 * code is its request's code plus one (DebitReserve 20, ReserveReply 21).
 */
export function requestFor(cause: Cause | null): InferredRequest | null {
  if (cause?.kind !== "message" || !cause.reply || cause.from === "switch") return null;
  const kind = kindOf(cause.label);
  if (kind === undefined || isReply(kind - 1)) return null;
  const request = msgKindNames[kind - 1];
  return request === undefined ? null : { label: request, to: cause.from };
}

/**
 * Milliseconds since the epoch, to the microsecond: the API writes six
 * fractional digits, and Date.parse keeps only three.
 */
function parseMicros(iso: string): number {
  const frac = /\.(\d+)/.exec(iso)?.[1] ?? "";
  return Date.parse(iso.replace(/\.\d+/, "")) + Number(`0.${frac === "" ? "0" : frac}`) * 1000;
}

/** What became of the Credit when the credit deadline fired, by scenario: the message the scenario is about. */
const creditFate: Partial<Record<NonNullable<Payment["scenario"]>, string>> = {
  credit_timeout: "Credit, held in transit",
  credit_result_lost: "Credit, every reply lost",
};

/**
 * The Credit the switch sent and heard nothing back from, when the credit
 * deadline fires: the API reports the timer, not the Credit, so it is drawn
 * as inferred, to the payee's bank, named with what the scenario did to it.
 */
function unansweredCredit(cause: Cause | null, p: Payment, accounts: readonly AccountSummary[]): InferredRequest | null {
  if (cause?.kind !== "timer" || cause.label !== "CreditDeadline") return null;
  const to = bankOf(accounts, p.payee);
  if (to === undefined) return null;
  return { label: (p.scenario === undefined ? undefined : creditFate[p.scenario]) ?? "Credit, no reply", to };
}

/** The payment's transitions in time order, with the lanes they involve: the PSP, the switch, the payer's and payee's banks, and any other sender. */
export function paymentSequence(p: Payment, accounts: readonly AccountSummary[]): PaymentSequence {
  const created = parseMicros(p.created_at);
  const rows = p.transitions
    .map((t, i) => {
      const cause = parseCause(t.cause);
      const ms = Math.round(Math.max(0, parseMicros(t.at) - created) * 1000) / 1000;
      return { i, row: { state: t.state, ms, cause, inferred: requestFor(cause) ?? unansweredCredit(cause, p, accounts) } };
    })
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
  const first = rows[0]?.ms;
  return { lanes: ["psp", "switch", ...[...banks].sort()], rows, sameTime: rows.every((r) => r.ms === first) };
}

/** A timer's API name in the recorder's words: "CreditDeadline" is "credit deadline". */
export function timerWords(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
}

/** The switch's terminal states: a trail that reaches one is complete. */
export const TERMINAL_STATES: ReadonlySet<SwitchStateName> = new Set<SwitchStateName>(["COMPLETED", "FAILED", "REVERSED"]);

/**
 * The switch state a decided payment's trail stops at, when the trail has
 * not reached a terminal state; null for a pending payment or a complete
 * trail. The switch reports COMPLETED once the payee bank has posted the
 * credit (ADR 0024), so an answer can come while its trail ends at
 * CREDIT_POSTED, before the payer bank's commit of the debit; a later GET
 * of the payment shows COMPLETED.
 */
export function trailBehind(p: Payment): SwitchStateName | null {
  if (p.status === "PENDING") return null;
  const last = p.transitions.at(-1)?.state;
  return last === undefined || TERMINAL_STATES.has(last) ? null : last;
}

/** Decimals the column is written with, at the least and at the most (a microsecond, the API's resolution), by unit. */
const DECIMALS = { s: [2, 6], ms: [0, 3] } as const;

/**
 * The time column of a payment's rows: one unit for every row (seconds when
 * any row is a second or more after the first, else milliseconds) and one
 * number of decimals, as few as keep rows at different times reading
 * differently ("+2.000 s", "+2.004 s" rather than "+2.00 s" twice). A
 * column of mixed units and precisions ("+126 µs",
 * "+2.0007 s", "+2.00031 s") read as unaligned.
 */
export function formatOffsets(ms: readonly number[]): string[] {
  const at = ms.map((m) => (Number.isFinite(m) && m > 0 ? m : 0));
  const secs = at.some((m) => m >= 1000);
  const unit = secs ? "s" : "ms";
  const [lo, hi] = secs ? DECIMALS.s : DECIMALS.ms;
  const write = (d: number) => at.map((m) => `+${(secs ? m / 1000 : m).toFixed(d)} ${unit}`);
  for (let d = lo; d < hi; d++) {
    const out = write(d);
    if (out.every((t, i) => i === 0 || at[i] === at[i - 1] || t !== out[i - 1])) return out;
  }
  return write(hi);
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

/** An amount typed in INR, with up to two decimals, in paise; null when it is not a number of that form. */
export function parseAmount(text: string): number | null {
  const t = text.trim();
  // Plain digits, or grouped in thousands as formatPaise writes them ("100,000,000.00").
  if (!/^(\d{1,12}|\d{1,3}(,\d{3}){1,3})(\.\d{1,2})?$/.test(t)) return null;
  return Math.round(Number(t.replaceAll(",", "")) * 100);
}

/** The Amount field's text once the reader leaves it: grouped as the help and the error write amounts; as typed when it does not parse. */
export function formatAmountField(text: string): string {
  const paise = parseAmount(text);
  return paise === null ? text : formatPaise(BigInt(paise));
}

/**
 * The Amount field's error, in INR with grouping as the form takes it
 * ("Amount must be 0.01 to 100,000,000.00 INR."), or null for an amount the
 * API accepts: from 1 paisa to Paise.MaxPaymentAmount.
 */
export function amountError(paise: number | null): string | null {
  if (paise !== null && paise >= 1 && paise <= Paise.MaxPaymentAmount) return null;
  return `Amount must be ${formatPaise(1n)} to ${formatPaise(BigInt(Paise.MaxPaymentAmount))} INR.`;
}

/** A server message as a sentence: capitalised, ending in a full stop. */
export function sentence(text: string): string {
  const t = text.trim();
  if (t === "") return t;
  const s = t.charAt(0).toUpperCase() + t.slice(1);
  return /[.!?]$/.test(s) ? s : `${s}.`;
}

/**
 * The sandbox server's base URL when run on this machine: it listens on
 * :8080 by default (SWITCHYARD_ADDR).
 */
export const LOCAL_API_URL = "http://localhost:8080";

/** One step of running the sandbox locally: what it does, and its command, from the repository root. */
export interface LocalStep {
  readonly what: string;
  readonly command: string;
}

/**
 * The two commands that run the sandbox on this machine, for a build with
 * no API URL. Without SWITCHYARD_DATABASE_URL the server keeps its state in
 * memory, and -dev generates its secrets for the one process;
 * SWITCHYARD_WEB_ORIGIN lets the Vite dev server (port 5173) call it, and
 * VITE_API_URL points the web app at it (main.tsx).
 */
export const LOCAL_STEPS: readonly LocalStep[] = [
  {
    what: "Start the sandbox API, with in-memory storage:",
    command: "SWITCHYARD_WEB_ORIGIN=http://localhost:5173 go run ./cmd/switchyard-server serve -dev",
  },
  {
    what: "In a second terminal, start this app pointed at it, then open localhost:5173/?view=sandbox:",
    command: `cd web && npm ci && VITE_API_URL=${LOCAL_API_URL} npm run dev`,
  },
];

/** Two accounts of a sandbox a local server created (POST /v1/sandboxes): bank1 savings and bank2 savings. */
const EXAMPLE_PAYER = "acc_0390cdf47bd62069";
const EXAMPLE_PAYEE = "acc_04c61830e937acf3";

/** An example payment request: 500.00 INR from a bank1 account to a bank2 account. */
export const EXAMPLE_REQUEST: ApiCall = {
  method: "POST",
  url: `${LOCAL_API_URL}/v1/payments`,
  headers: { Authorization: "Bearer $SWITCHYARD_API_KEY", "Content-Type": "application/json", "Idempotency-Key": "order-1" },
  body: JSON.stringify({ payer: EXAMPLE_PAYER, payee: EXAMPLE_PAYEE, amount: 50_000 }),
};

/** What a local cmd/switchyard-server answered to EXAMPLE_REQUEST, with 200 OK. */
export const EXAMPLE_PAYMENT: Payment = {
  id: "txn_0000000100000001",
  status: "COMPLETED",
  payer: EXAMPLE_PAYER,
  payee: EXAMPLE_PAYEE,
  amount: 50_000,
  scenario: "none",
  created_at: "2026-12-10T18:17:26.208751Z",
  transitions: [
    { state: "INITIATED", at: "2026-12-10T18:17:26.208756Z", cause: "Pay from psp" },
    { state: "DEBIT_RESERVED", at: "2026-12-10T18:17:26.209141Z", cause: "ReserveReply RESERVED from bank1" },
    { state: "CREDIT_POSTED", at: "2026-12-10T18:17:26.209229Z", cause: "CreditReply CREDITED from bank2" },
    { state: "COMPLETED", at: "2026-12-10T18:17:26.209251Z", cause: "CommitReply COMMITTED from bank1" },
  ],
};

/** A JSON object's fields as "key": value pairs. */
const pairs = (o: object) => Object.entries(o).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`);

/**
 * A payment as indented JSON with each transition on two lines, its state
 * and time, then its cause, so the example fits a half-width column; it
 * parses back to the same payment.
 */
export function paymentJson(p: Payment): string {
  const { transitions, ...rest } = p;
  const rows = transitions.map((t) => {
    const { cause, ...when } = t;
    const tail = cause === undefined ? "" : `,\n      ${pairs({ cause }).join("")}`;
    return `    { ${pairs(when).join(", ")}${tail} }`;
  });
  return ["{", ...pairs(rest).map((f) => `  ${f},`), '  "transitions": [', rows.join(",\n"), "  ]", "}"].join("\n");
}
