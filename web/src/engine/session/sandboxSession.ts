import {
  ApiError,
  SandboxApi,
  type AccountSummary,
  type ApiCall,
  type FetchFn,
  type LoggedCall,
  type Payment,
  type PaymentRequest,
  type SandboxCreated,
} from "../api/sandbox.ts";
import { Store } from "./store.ts";

export type Connection =
  | { readonly kind: "unconfigured" }
  | { readonly kind: "idle" }
  | { readonly kind: "checking" }
  /**
   * The health check is slow or failing: a free-tier host is starting the
   * server. startedAt is when the check began (RetryClock.now), attempt the
   * number of the health check under way, windowMs how long it is retried.
   */
  | { readonly kind: "waking"; readonly startedAt: number; readonly attempt: number; readonly windowMs: number }
  | { readonly kind: "online" }
  | { readonly kind: "offline"; readonly message: string };

/** A failed request, described for the view. */
export interface SandboxError {
  readonly kind: "rate-limited" | "validation" | "denied" | "busy" | "network" | "server";
  readonly title: string;
  readonly detail: string;
  /** HTTP status, or null for a network failure. */
  readonly status: number | null;
  /** The problem code from api/openapi.yaml, when the server sent one. */
  readonly code: string | null;
  /** Seconds to wait before retrying, from Retry-After. */
  readonly retryAfter: number | null;
}

export interface SandboxState {
  readonly connection: Connection;
  readonly sandbox: SandboxCreated | null;
  readonly accounts: readonly AccountSummary[];
  /**
   * The id of the payment answered since the balances were read, or null
   * when they are current: a payment is one request, so its balances are
   * read only when the reader asks (ADR 0030).
   */
  readonly balancesBefore: string | null;
  /** The request under way: one per action, never a follow-up the reader did not ask for. */
  readonly busy: "creating" | "paying" | "checking" | "refreshing" | null;
  readonly payment: Payment | null;
  readonly error: SandboxError | null;
  /**
   * The calls made for the current sandbox (from the request that created
   * it), with their outcomes, newest last, for the curl panel. Before the
   * first sandbox, every call made.
   */
  readonly calls: readonly LoggedCall[];
}

/** How long a health check may take before the UI says the server is waking. */
export const WAKING_AFTER_MS = 1500;
/**
 * How long failed health checks are retried before the server is reported
 * unreachable. A free-tier host refuses connections or answers with an
 * error for up to about a minute while it starts the server.
 */
export const WAKE_WINDOW_MS = 75_000;
/** The first retry delay; each later delay doubles, up to MAX_RETRY_MS. */
export const FIRST_RETRY_MS = 2000;
export const MAX_RETRY_MS = 15_000;
/**
 * How long one health check may go unanswered before it is abandoned and
 * retried. A host that holds requests while it starts the server answers
 * within this; one that never answers still lets the window run out.
 */
export const ATTEMPT_TIMEOUT_MS = 20_000;

/** Time source for health check retries and the seconds the page counts, replaceable in tests. */
export interface RetryClock {
  now(): number;
  wait(ms: number): Promise<void>;
  /** Calls fn every ms until the returned function is called. */
  every(ms: number, fn: () => void): () => void;
}

const realClock: RetryClock = {
  now: () => Date.now(),
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  every: (ms, fn) => {
    const id = setInterval(fn, ms);
    return () => {
      clearInterval(id);
    };
  },
};

/** The seconds the page counts, each second while one of them runs. */
export interface SandboxSeconds {
  /** Seconds left of the wait a refusal asked for (Retry-After), 0 when there is none. */
  readonly retryWait: number;
  /** Seconds since the health checks of a waking server began, 0 when it is not waking. */
  readonly waking: number;
  /** The clock's time, in ms, as of the last count or change of state. */
  readonly now: number;
}

const SECOND_MS = 1000;

export interface SandboxSessionOptions {
  readonly baseUrl: string | undefined;
  readonly fetch: FetchFn;
  readonly newKey?: () => string;
  readonly wakingAfterMs?: number;
  readonly wakeWindowMs?: number;
  readonly attemptTimeoutMs?: number;
  readonly clock?: RetryClock;
}

/** A payment request sent without a definite answer, with the Idempotency-Key it was sent with. */
interface Unanswered {
  readonly key: string;
  readonly body: string;
}

/**
 * Drives the sandbox view against the HTTP API. It never blocks the
 * simulator views: nothing here runs until the sandbox view asks.
 */
export class SandboxSession {
  readonly state: Store<SandboxState>;
  readonly seconds: Store<SandboxSeconds>;
  private readonly api: SandboxApi | null;
  private readonly newKey: () => string;
  private readonly wakingAfterMs: number;
  private readonly wakeWindowMs: number;
  private readonly attemptTimeoutMs: number;
  private readonly clock: RetryClock;
  private abort: AbortController | null = null;
  /**
   * The last payment request, while no definite answer to it has come (no
   * answer, a gateway error, a timeout, a cancel). Sending the same request
   * again reuses its key, so the server returns the payment it may already
   * have made instead of making a second one.
   */
  private unanswered: Unanswered | null = null;
  /** When the wait of the current refusal ends, on the clock. */
  private retryUntil: { readonly error: SandboxError; readonly at: number } | null = null;
  private stopTicks: (() => void) | null = null;

  constructor(opts: SandboxSessionOptions) {
    const base = opts.baseUrl?.trim() ?? "";
    this.api = base === "" ? null : new SandboxApi(
      base,
      opts.fetch,
      (c) => {
        this.patch({ calls: [...this.state.get().calls, c] });
      },
      (c, status) => {
        this.patch({ calls: this.state.get().calls.map((x) => (x === c ? { ...c, status } : x)) });
      },
    );
    this.newKey = opts.newKey ?? (() => crypto.randomUUID());
    this.wakingAfterMs = opts.wakingAfterMs ?? WAKING_AFTER_MS;
    this.wakeWindowMs = opts.wakeWindowMs ?? WAKE_WINDOW_MS;
    this.attemptTimeoutMs = opts.attemptTimeoutMs ?? ATTEMPT_TIMEOUT_MS;
    this.clock = opts.clock ?? realClock;
    this.state = new Store<SandboxState>({
      connection: this.api === null ? { kind: "unconfigured" } : { kind: "idle" },
      sandbox: null,
      accounts: [],
      balancesBefore: null,
      busy: null,
      payment: null,
      error: null,
      calls: [],
    });
    this.seconds = new Store<SandboxSeconds>({ retryWait: 0, waking: 0, now: this.clock.now() });
    this.state.subscribe(() => {
      this.count();
    });
  }

  /**
   * Counts the seconds of a refusal's wait and of a waking server, and runs
   * the clock each second while either is under way.
   */
  private count(): void {
    const s = this.state.get();
    const now = this.clock.now();
    if (s.error !== this.retryUntil?.error) {
      const after = s.error?.retryAfter ?? null;
      this.retryUntil = s.error !== null && after !== null ? { error: s.error, at: now + after * SECOND_MS } : null;
    }
    const retryWait = this.retryUntil === null ? 0 : Math.max(0, Math.ceil((this.retryUntil.at - now) / SECOND_MS));
    const c = s.connection;
    const waking = c.kind === "waking" ? Math.min(Math.max(0, Math.floor((now - c.startedAt) / SECOND_MS)), Math.round(c.windowMs / SECOND_MS)) : 0;
    const was = this.seconds.get();
    if (was.retryWait !== retryWait || was.waking !== waking || was.now !== now) this.seconds.set({ retryWait, waking, now });
    const running = retryWait > 0 || c.kind === "waking";
    if (running && this.stopTicks === null) {
      this.stopTicks = this.clock.every(SECOND_MS, () => {
        this.count();
      });
    } else if (!running && this.stopTicks !== null) {
      this.stopTicks();
      this.stopTicks = null;
    }
  }

  get baseUrl(): string | null {
    return this.api?.baseUrl ?? null;
  }

  /** The request that creating a sandbox sends, null when no server is configured. */
  get createCall(): ApiCall | null {
    return this.api?.createSandboxCall() ?? null;
  }

  private patch(p: Partial<SandboxState>): void {
    this.state.set({ ...this.state.get(), ...p });
  }

  /**
   * Checks /healthz until it answers, retrying failures with doubling delays
   * for at most the wake window, during which the connection is "waking".
   * Each check is abandoned after the attempt timeout. Only health checks
   * are retried; no other request is ever sent twice by the session. Safe to
   * call repeatedly; only one check runs. Call it again after "offline" to
   * retry.
   */
  async connect(): Promise<void> {
    const api = this.api;
    const c = this.state.get().connection.kind;
    if (api === null || c === "checking" || c === "waking" || c === "online") return;
    this.patch({ connection: { kind: "checking" } });
    const start = this.clock.now();
    let attempt = 1;
    const waking = () => {
      this.patch({ connection: { kind: "waking", startedAt: start, attempt, windowMs: this.wakeWindowMs } });
    };
    const timer = setTimeout(() => {
      if (this.state.get().connection.kind === "checking") waking();
    }, this.wakingAfterMs);
    let delay = FIRST_RETRY_MS;
    let ok = await api.health(undefined, this.attemptTimeoutMs);
    while (!ok && this.clock.now() - start + delay <= this.wakeWindowMs) {
      waking();
      await this.clock.wait(delay);
      delay = Math.min(delay * 2, MAX_RETRY_MS);
      attempt++;
      // Another request (creating a sandbox) may have reached the server meanwhile.
      if (this.state.get().connection.kind === "online") {
        ok = true;
        break;
      }
      waking();
      ok = await api.health(undefined, this.attemptTimeoutMs);
    }
    clearTimeout(timer);
    const waited = Math.round((this.clock.now() - start) / 1000);
    this.patch({
      connection: ok ? { kind: "online" } : { kind: "offline", message: `No answer from ${api.baseUrl}/healthz after ${String(waited)} s.` },
    });
  }

  /**
   * After a request got no answer from the server, or a gateway error in
   * place of one, the host may have stopped the server while the page was
   * open: check it again, showing "waking" while it starts.
   */
  private recheck(e: unknown): void {
    if (!noAnswer(e) || this.state.get().connection.kind !== "online") return;
    this.patch({ connection: { kind: "idle" } });
    void this.connect();
  }

  private async run<T>(busy: SandboxState["busy"], fn: (api: SandboxApi, signal: AbortSignal) => Promise<T>): Promise<T | null> {
    const api = this.api;
    if (api === null) return null;
    this.abort?.abort();
    const abort = new AbortController();
    this.abort = abort;
    this.patch({ busy, error: null });
    try {
      return await fn(api, abort.signal);
    } catch (e) {
      if (!abort.signal.aborted) {
        this.patch({ error: describeError(e) });
        this.recheck(e);
      }
      return null;
    } finally {
      if (this.abort === abort) {
        this.abort = null;
        this.patch({ busy: null });
      }
    }
  }

  /** Creates a sandbox; the curl history then starts again from the request that created it. */
  async createSandbox(): Promise<void> {
    const from = this.state.get().calls.length;
    const created = await this.run("creating", (api, signal) => api.createSandbox(signal));
    if (created !== null) {
      const calls = this.state.get().calls.slice(from);
      this.patch({ sandbox: created, accounts: created.accounts, balancesBefore: null, payment: null, connection: { kind: "online" }, calls });
    }
  }

  /** Reads every account's balance with one request (GET /v1/accounts). */
  async refreshAccounts(): Promise<void> {
    const sb = this.state.get().sandbox;
    if (sb === null) return;
    const list = await this.run("refreshing", (api, signal) => api.listAccounts(sb.api_key, signal));
    if (list !== null) {
      this.patch({ accounts: list.accounts.map((a) => ({ id: a.id, bank: a.bank, label: a.label, available: a.available })), balancesBefore: null });
    }
  }

  /**
   * Asks for the shown payment once more, with one GET that waits on the
   * server while it is PENDING. Only the reader asks; the session never
   * polls.
   */
  async checkStatus(): Promise<void> {
    const sb = this.state.get().sandbox;
    const shown = this.state.get().payment;
    if (sb === null || shown === null) return;
    const p = await this.run("checking", (api, signal) => api.getPayment(sb.api_key, shown.id, signal));
    if (p !== null && this.state.get().payment?.id === p.id) this.patch({ payment: p });
  }

  /**
   * Sends one payment request, which waits on the server for a terminal
   * status, and nothing else: a payment still PENDING is shown so, for the
   * reader to check again, and the balances are marked as read before it.
   * A request equal to the last one, sent again after that one got no
   * definite answer, carries the same Idempotency-Key; any other gets a new
   * key.
   */
  async sendPayment(req: PaymentRequest): Promise<void> {
    const sb = this.state.get().sandbox;
    if (sb === null) return;
    const body = JSON.stringify({ sandbox: sb.sandbox_id, req });
    const last = this.unanswered;
    const sent: Unanswered = last !== null && last.body === body ? last : { key: this.newKey(), body };
    this.unanswered = sent;
    this.patch({ payment: null });
    const answer = await this.run("paying", async (api, signal): Promise<Payment> => {
      try {
        const p = await api.createPayment(sb.api_key, sent.key, req, signal);
        this.settle(sent);
        return p;
      } catch (e) {
        if (e instanceof ApiError && e.status < 500) this.settle(sent);
        throw e;
      }
    });
    if (answer !== null) this.patch({ payment: answer, balancesBefore: answer.id });
  }

  /** The server answered the request: a repeat of it is a new payment. */
  private settle(sent: Unanswered): void {
    if (this.unanswered === sent) this.unanswered = null;
  }

  cancel(): void {
    this.abort?.abort();
  }
}

const titles: Readonly<Record<SandboxError["kind"], string>> = {
  "rate-limited": "Rate limited",
  validation: "Request rejected",
  denied: "Not allowed",
  busy: "Server busy",
  network: "Server unreachable",
  server: "Request failed",
};

/** The kind of error an HTTP status reports. */
export function kindOf(status: number): SandboxError["kind"] {
  if (status === 429) return "rate-limited";
  if (status === 400 || status === 413 || status === 422) return "validation";
  if (status === 401 || status === 403 || status === 404) return "denied";
  if (status === 409 || status === 503) return "busy";
  return "server";
}

/**
 * Whether an error is one to wait out (rate limited, server busy) rather
 * than a refusal: shown in the warning tone, the others in the violation
 * tone, wherever the page reports it.
 */
export function isSoftError(kind: SandboxError["kind"]): boolean {
  return kind === "rate-limited" || kind === "busy";
}

/**
 * Whether a request failed without an answer from the server itself: no
 * response, a response that is not the API's JSON (a host's loading or
 * error page), or a gateway error (502, 503, 504) without problem details.
 * The API's own errors always carry problem details.
 */
export function noAnswer(e: unknown): boolean {
  if (e instanceof ApiError) return e.problem === null && (e.status === 502 || e.status === 503 || e.status === 504);
  return e instanceof TypeError || e instanceof SyntaxError;
}

/** What happens after a request that got no answer, for the error's detail. */
const AGAIN = "The page checks the server again. Sending the same payment again reuses its Idempotency-Key, so the server does not make it twice.";

/** Describes a failed request: its HTTP status, problem code, and Retry-After, if any. */
export function describeError(e: unknown): SandboxError {
  if (e instanceof ApiError && noAnswer(e)) {
    return {
      kind: "network",
      title: titles.network,
      detail: `The host answered HTTP ${String(e.status)} in place of the server, which may be starting or restarting. ${AGAIN}`,
      status: e.status,
      code: null,
      retryAfter: e.retryAfter,
    };
  }
  if (e instanceof SyntaxError) {
    return { kind: "network", title: titles.network, detail: `The answer was not the API's JSON, so it did not come from the server. ${AGAIN}`, status: null, code: null, retryAfter: null };
  }
  if (e instanceof ApiError) {
    const kind = kindOf(e.status);
    return { kind, title: titles[kind], detail: e.message, status: e.status, code: e.problem?.code ?? null, retryAfter: e.retryAfter };
  }
  if (e instanceof TypeError) {
    return {
      kind: "network",
      title: titles.network,
      detail: `Network error: ${e.message}. Is the server running and is CORS allowing this origin? ${AGAIN}`,
      status: null,
      code: null,
      retryAfter: null,
    };
  }
  return { kind: "server", title: titles.server, detail: e instanceof Error ? e.message : String(e), status: null, code: null, retryAfter: null };
}
