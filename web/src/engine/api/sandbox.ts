import type { components } from "../../gen/api.ts";

export type SandboxCreated = components["schemas"]["SandboxCreated"];
export type Account = components["schemas"]["Account"];
export type AccountSummary = components["schemas"]["AccountSummary"];
export type Payment = components["schemas"]["Payment"];
export type PaymentRequest = components["schemas"]["PaymentRequest"];
export type Problem = components["schemas"]["Problem"];
export type Scenario = components["schemas"]["Scenario"];
export type SwitchStateName = components["schemas"]["SwitchState"];

/**
 * An account's balances as GET /v1/accounts lists them: the object GET
 * /v1/accounts/{id} returns, without its ledger entries.
 */
export type AccountBalances = Omit<Account, "entries" | "next_cursor">;

/** The answer of GET /v1/accounts: every account of the sandbox, in the sandbox's order. */
export interface AccountList {
  readonly accounts: readonly AccountBalances[];
}

export const SCENARIOS: readonly Scenario[] = ["none", "beneficiary_declines", "credit_timeout", "credit_result_lost"];

export function isScenario(v: string): v is Scenario {
  return (SCENARIOS as readonly string[]).includes(v);
}

/** The longest wait the API allows (api/openapi.yaml, Wait): one request waits as long as it can for a terminal status. */
export const LONG_POLL_WAIT = "10s";

export class ApiError extends Error {
  readonly status: number;
  readonly problem: Problem | null;
  /** Seconds from the Retry-After header, when the server sent one. */
  readonly retryAfter: number | null;
  constructor(status: number, problem: Problem | null, message: string, retryAfter: number | null = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.problem = problem;
    this.retryAfter = retryAfter;
  }
}

/** Parses a Retry-After header given in seconds (the form the server sends). */
export function retryAfterSeconds(v: string | null): number | null {
  if (v === null || !/^\d{1,9}$/.test(v.trim())) return null;
  return Number(v.trim());
}

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

/** One HTTP call, described so that the UI can show the equivalent curl. */
export interface ApiCall {
  readonly method: "GET" | "POST";
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
}

/** A call with its outcome: the HTTP status, null when no answer came, absent while in flight. */
export interface LoggedCall extends ApiCall {
  readonly status?: number | null;
}

/** A call the server refused or never answered. */
export function failed(c: LoggedCall): boolean {
  return c.status === null || (c.status !== undefined && c.status >= 400);
}

/** Shell-quotes a value with single quotes. */
function q(v: string): string {
  return `'${v.replaceAll("'", `'\\''`)}'`;
}

/** The words of the curl command for a call. The API key is shown as $SWITCHYARD_API_KEY. */
function curlParts(call: ApiCall): string[] {
  const parts = ["curl", "-sS"];
  if (call.method !== "GET") parts.push(`-X ${call.method}`);
  for (const [k, v] of Object.entries(call.headers)) {
    // The key is shown once at sandbox creation; keep it out of copied commands.
    parts.push(`-H ${k === "Authorization" ? `"Authorization: Bearer $SWITCHYARD_API_KEY"` : q(`${k}: ${v}`)}`);
  }
  if (call.body !== undefined) parts.push(`-d ${q(call.body)}`);
  parts.push(q(call.url));
  return parts;
}

/** The curl command for a call, on one line. */
export function curlFor(call: ApiCall): string {
  return curlParts(call).join(" ");
}

/** Commands up to this long stay on one line. */
const ONE_LINE = 72;

/**
 * The curl command for display and copying: on one line when short, else one
 * option per line with backslash continuations, so it reads in a narrow
 * panel and still pastes into a shell as one command.
 */
export function curlDisplay(call: ApiCall): string {
  const parts = curlParts(call);
  const line = parts.join(" ");
  if (line.length <= ONE_LINE) return line;
  // curl, -sS, and the method share the first line.
  const head = parts.filter((w) => w === "curl" || w === "-sS" || w.startsWith("-X "));
  const rest = parts.slice(head.length);
  return [head.join(" "), ...rest].join(" \\\n  ");
}

export function isTerminal(p: Payment): boolean {
  return p.status !== "PENDING";
}

/**
 * Client for the sandbox API (api/openapi.yaml). Every method reports the
 * call it makes through `onCall`, for the curl panel.
 */
export class SandboxApi {
  readonly baseUrl: string;
  private readonly fetchFn: FetchFn;
  private readonly onCall: (c: ApiCall) => void;
  private readonly onResult: (c: ApiCall, status: number | null) => void;

  /**
   * onCall hears of each call as it is sent; onResult hears its HTTP status,
   * or null when no answer came (it is not told of aborted calls).
   */
  constructor(
    baseUrl: string,
    fetchFn: FetchFn,
    onCall: (c: ApiCall) => void = () => undefined,
    onResult: (c: ApiCall, status: number | null) => void = () => undefined,
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.fetchFn = fetchFn;
    this.onCall = onCall;
    this.onResult = onResult;
  }

  private async send<T>(call: ApiCall, signal?: AbortSignal): Promise<T> {
    this.onCall(call);
    const init: RequestInit = { method: call.method, headers: call.headers };
    if (call.body !== undefined) init.body = call.body;
    if (signal !== undefined) init.signal = signal;
    let res: Response;
    try {
      res = await this.fetchFn(call.url, init);
    } catch (e) {
      if (signal?.aborted !== true) this.onResult(call, null);
      throw e;
    }
    this.onResult(call, res.status);
    const text = await res.text();
    if (!res.ok) {
      // An error from a gateway in front of the server need not be JSON.
      const json = parseOrNull(text);
      const problem = isProblem(json) ? json : null;
      throw new ApiError(res.status, problem, problem?.detail ?? problem?.title ?? `HTTP ${res.status}`, retryAfterSeconds(res.headers.get("Retry-After")));
    }
    // A success that is not JSON did not come from the API: a SyntaxError.
    return (text === "" ? null : JSON.parse(text)) as T;
  }

  private auth(apiKey: string): Record<string, string> {
    return { Authorization: `Bearer ${apiKey}` };
  }

  /**
   * Liveness probe. Resolves false instead of throwing when the server
   * refuses, answers with an error or with something other than JSON (a
   * host's loading page), or does not answer within timeoutMs. Throws only
   * when the caller's signal aborts it.
   */
  async health(signal?: AbortSignal, timeoutMs?: number): Promise<boolean> {
    const attempt = new AbortController();
    const stop = () => {
      attempt.abort();
    };
    signal?.addEventListener("abort", stop);
    if (signal?.aborted === true) attempt.abort();
    const timer = timeoutMs === undefined ? undefined : setTimeout(stop, timeoutMs);
    try {
      await this.send<unknown>({ method: "GET", url: `${this.baseUrl}/healthz`, headers: {} }, attempt.signal);
      return true;
    } catch (e) {
      if (signal?.aborted === true) throw e;
      return false;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
    }
  }

  /** The call that creates a sandbox, to show before it is made. */
  createSandboxCall(): ApiCall {
    return { method: "POST", url: `${this.baseUrl}/v1/sandboxes`, headers: {} };
  }

  createSandbox(signal?: AbortSignal): Promise<SandboxCreated> {
    return this.send(this.createSandboxCall(), signal);
  }

  /** Every account's balances, in one request. */
  listAccounts(apiKey: string, signal?: AbortSignal): Promise<AccountList> {
    return this.send({ method: "GET", url: `${this.baseUrl}/v1/accounts`, headers: this.auth(apiKey) }, signal);
  }

  createPayment(apiKey: string, idempotencyKey: string, req: PaymentRequest, signal?: AbortSignal): Promise<Payment> {
    return this.send(
      {
        method: "POST",
        url: `${this.baseUrl}/v1/payments?wait=${LONG_POLL_WAIT}`,
        headers: { ...this.auth(apiKey), "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
        body: JSON.stringify(req),
      },
      signal,
    );
  }

  /** One request for the payment, which waits on the server while it is PENDING. */
  getPayment(apiKey: string, id: string, signal?: AbortSignal): Promise<Payment> {
    return this.send(
      { method: "GET", url: `${this.baseUrl}/v1/payments/${encodeURIComponent(id)}?wait=${LONG_POLL_WAIT}`, headers: this.auth(apiKey) },
      signal,
    );
  }
}

function parseOrNull(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function isProblem(v: unknown): v is Problem {
  return typeof v === "object" && v !== null && "title" in v && "status" in v && "code" in v;
}
