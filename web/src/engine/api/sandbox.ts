import type { components } from "../../gen/api.ts";

export type SandboxCreated = components["schemas"]["SandboxCreated"];
export type Account = components["schemas"]["Account"];
export type AccountSummary = components["schemas"]["AccountSummary"];
export type Payment = components["schemas"]["Payment"];
export type PaymentRequest = components["schemas"]["PaymentRequest"];
export type Problem = components["schemas"]["Problem"];
export type Scenario = components["schemas"]["Scenario"];
export type SwitchStateName = components["schemas"]["SwitchState"];

export const SCENARIOS: readonly Scenario[] = ["none", "beneficiary_declines", "credit_timeout", "credit_result_lost"];
export const LONG_POLL_WAIT = "5s";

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

/** Shell-quotes a value with single quotes. */
function q(v: string): string {
  return `'${v.replaceAll("'", `'\\''`)}'`;
}

/** The curl command for a call. The API key is shown as $SWITCHYARD_API_KEY. */
export function curlFor(call: ApiCall): string {
  const parts = ["curl", "-sS"];
  if (call.method !== "GET") parts.push("-X", call.method);
  for (const [k, v] of Object.entries(call.headers)) {
    // The key is shown once at sandbox creation; keep it out of copied commands.
    parts.push("-H", k === "Authorization" ? `"Authorization: Bearer $SWITCHYARD_API_KEY"` : q(`${k}: ${v}`));
  }
  if (call.body !== undefined) parts.push("-d", q(call.body));
  parts.push(q(call.url));
  return parts.join(" ");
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

  constructor(baseUrl: string, fetchFn: FetchFn, onCall: (c: ApiCall) => void = () => undefined) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.fetchFn = fetchFn;
    this.onCall = onCall;
  }

  private async send<T>(call: ApiCall, signal?: AbortSignal): Promise<T> {
    this.onCall(call);
    const init: RequestInit = { method: call.method, headers: call.headers };
    if (call.body !== undefined) init.body = call.body;
    if (signal !== undefined) init.signal = signal;
    const res = await this.fetchFn(call.url, init);
    const text = await res.text();
    const json: unknown = text === "" ? null : JSON.parse(text);
    if (!res.ok) {
      const problem = isProblem(json) ? json : null;
      throw new ApiError(res.status, problem, problem?.detail ?? problem?.title ?? `HTTP ${res.status}`, retryAfterSeconds(res.headers.get("Retry-After")));
    }
    return json as T;
  }

  private auth(apiKey: string): Record<string, string> {
    return { Authorization: `Bearer ${apiKey}` };
  }

  /** Liveness probe. Resolves false instead of throwing on network errors. */
  async health(signal?: AbortSignal): Promise<boolean> {
    try {
      await this.send<unknown>({ method: "GET", url: `${this.baseUrl}/healthz`, headers: {} }, signal);
      return true;
    } catch (e) {
      if (signal?.aborted === true) throw e;
      return false;
    }
  }

  createSandbox(signal?: AbortSignal): Promise<SandboxCreated> {
    return this.send({ method: "POST", url: `${this.baseUrl}/v1/sandboxes`, headers: {} }, signal);
  }

  getAccount(apiKey: string, id: string, signal?: AbortSignal): Promise<Account> {
    return this.send({ method: "GET", url: `${this.baseUrl}/v1/accounts/${encodeURIComponent(id)}`, headers: this.auth(apiKey) }, signal);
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

  getPayment(apiKey: string, id: string, signal?: AbortSignal): Promise<Payment> {
    return this.send(
      { method: "GET", url: `${this.baseUrl}/v1/payments/${encodeURIComponent(id)}?wait=${LONG_POLL_WAIT}`, headers: this.auth(apiKey) },
      signal,
    );
  }

  /**
   * Long-polls until the payment is terminal. Each request waits on the
   * server; there is no client-side timer between requests.
   */
  async untilTerminal(apiKey: string, first: Payment, onUpdate: (p: Payment) => void, signal?: AbortSignal, maxPolls = 24): Promise<Payment> {
    let p = first;
    for (let i = 0; i < maxPolls && !isTerminal(p); i++) {
      p = await this.getPayment(apiKey, p.id, signal);
      onUpdate(p);
    }
    return p;
  }
}

function isProblem(v: unknown): v is Problem {
  return typeof v === "object" && v !== null && "title" in v && "status" in v && "code" in v;
}
