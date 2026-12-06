import {
  ApiError,
  SandboxApi,
  isTerminal,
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
  /** The health check is slow: a free-tier host is starting the server. */
  | { readonly kind: "waking" }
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
  readonly busy: "creating" | "paying" | "polling" | "refreshing" | null;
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

/** Time source for health check retries, replaceable in tests. */
export interface RetryClock {
  now(): number;
  wait(ms: number): Promise<void>;
}

const realClock: RetryClock = {
  now: () => Date.now(),
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

export interface SandboxSessionOptions {
  readonly baseUrl: string | undefined;
  readonly fetch: FetchFn;
  readonly newKey?: () => string;
  readonly wakingAfterMs?: number;
  readonly wakeWindowMs?: number;
  readonly clock?: RetryClock;
}

/**
 * Drives the sandbox view against the HTTP API. It never blocks the
 * simulator views: nothing here runs until the sandbox view asks.
 */
export class SandboxSession {
  readonly state: Store<SandboxState>;
  private readonly api: SandboxApi | null;
  private readonly newKey: () => string;
  private readonly wakingAfterMs: number;
  private readonly wakeWindowMs: number;
  private readonly clock: RetryClock;
  private abort: AbortController | null = null;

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
    this.clock = opts.clock ?? realClock;
    this.state = new Store<SandboxState>({
      connection: this.api === null ? { kind: "unconfigured" } : { kind: "idle" },
      sandbox: null,
      accounts: [],
      busy: null,
      payment: null,
      error: null,
      calls: [],
    });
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
   * Safe to call repeatedly; only one check runs. Call it again after
   * "offline" to retry.
   */
  async connect(): Promise<void> {
    const api = this.api;
    const c = this.state.get().connection.kind;
    if (api === null || c === "checking" || c === "waking" || c === "online") return;
    this.patch({ connection: { kind: "checking" } });
    const timer = setTimeout(() => {
      if (this.state.get().connection.kind === "checking") this.patch({ connection: { kind: "waking" } });
    }, this.wakingAfterMs);
    const start = this.clock.now();
    let delay = FIRST_RETRY_MS;
    let ok = await api.health();
    while (!ok && this.clock.now() - start + delay <= this.wakeWindowMs) {
      this.patch({ connection: { kind: "waking" } });
      await this.clock.wait(delay);
      delay = Math.min(delay * 2, MAX_RETRY_MS);
      // Another request (creating a sandbox) may have reached the server meanwhile.
      ok = this.state.get().connection.kind === "online" || (await api.health());
    }
    clearTimeout(timer);
    const waited = Math.round((this.clock.now() - start) / 1000);
    this.patch({
      connection: ok ? { kind: "online" } : { kind: "offline", message: `No answer from ${api.baseUrl}/healthz after ${String(waited)} s.` },
    });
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
      if (!abort.signal.aborted) this.patch({ error: describeError(e) });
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
      this.patch({ sandbox: created, accounts: created.accounts, payment: null, connection: { kind: "online" }, calls });
    }
  }

  async refreshAccounts(): Promise<void> {
    const sb = this.state.get().sandbox;
    if (sb === null) return;
    const accounts = await this.run("refreshing", (api, signal) =>
      Promise.all(sb.accounts.map((a) => api.getAccount(sb.api_key, a.id, signal))),
    );
    if (accounts !== null) {
      this.patch({ accounts: accounts.map((a) => ({ id: a.id, bank: a.bank, label: a.label, available: a.available })) });
    }
  }

  async sendPayment(req: PaymentRequest): Promise<void> {
    const sb = this.state.get().sandbox;
    if (sb === null) return;
    this.patch({ payment: null });
    const final = await this.run("paying", async (api, signal) => {
      let p = await api.createPayment(sb.api_key, this.newKey(), req, signal);
      this.patch({ payment: p });
      if (!isTerminal(p)) {
        this.patch({ busy: "polling" });
        p = await api.untilTerminal(sb.api_key, p, (u) => { this.patch({ payment: u }); }, signal);
      }
      return p;
    });
    if (final !== null) {
      this.patch({ payment: final });
      await this.refreshAccounts();
    }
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

/** Describes a failed request: its HTTP status, problem code, and Retry-After, if any. */
export function describeError(e: unknown): SandboxError {
  if (e instanceof ApiError) {
    const kind = kindOf(e.status);
    return { kind, title: titles[kind], detail: e.message, status: e.status, code: e.problem?.code ?? null, retryAfter: e.retryAfter };
  }
  if (e instanceof TypeError) {
    return {
      kind: "network",
      title: titles.network,
      detail: `Network error: ${e.message}. Is the server running and is CORS allowing this origin?`,
      status: null,
      code: null,
      retryAfter: null,
    };
  }
  return { kind: "server", title: titles.server, detail: e instanceof Error ? e.message : String(e), status: null, code: null, retryAfter: null };
}
