import {
  ApiError,
  SandboxApi,
  isTerminal,
  type AccountSummary,
  type ApiCall,
  type FetchFn,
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

export interface SandboxState {
  readonly connection: Connection;
  readonly sandbox: SandboxCreated | null;
  readonly accounts: readonly AccountSummary[];
  readonly busy: "creating" | "paying" | "polling" | "refreshing" | null;
  readonly payment: Payment | null;
  readonly error: string | null;
  /** Every call made, newest last, for the curl panel. */
  readonly calls: readonly ApiCall[];
}

/** How long a health check may take before the UI says the server is waking. */
export const WAKING_AFTER_MS = 1500;

export interface SandboxSessionOptions {
  readonly baseUrl: string | undefined;
  readonly fetch: FetchFn;
  readonly newKey?: () => string;
  readonly wakingAfterMs?: number;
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
  private abort: AbortController | null = null;

  constructor(opts: SandboxSessionOptions) {
    const base = opts.baseUrl?.trim() ?? "";
    this.api = base === "" ? null : new SandboxApi(base, opts.fetch, (c) => {
      this.patch({ calls: [...this.state.get().calls, c] });
    });
    this.newKey = opts.newKey ?? (() => crypto.randomUUID());
    this.wakingAfterMs = opts.wakingAfterMs ?? WAKING_AFTER_MS;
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

  private patch(p: Partial<SandboxState>): void {
    this.state.set({ ...this.state.get(), ...p });
  }

  /** Checks /healthz once. Safe to call repeatedly; only one check runs. */
  async connect(): Promise<void> {
    const api = this.api;
    const c = this.state.get().connection.kind;
    if (api === null || c === "checking" || c === "waking" || c === "online") return;
    this.patch({ connection: { kind: "checking" } });
    const timer = setTimeout(() => {
      if (this.state.get().connection.kind === "checking") this.patch({ connection: { kind: "waking" } });
    }, this.wakingAfterMs);
    const ok = await api.health();
    clearTimeout(timer);
    this.patch({
      connection: ok ? { kind: "online" } : { kind: "offline", message: `No answer from ${api.baseUrl}/healthz.` },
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

  async createSandbox(): Promise<void> {
    const created = await this.run("creating", (api, signal) => api.createSandbox(signal));
    if (created !== null) this.patch({ sandbox: created, accounts: created.accounts, payment: null, connection: { kind: "online" } });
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

function describeError(e: unknown): string {
  if (e instanceof ApiError) {
    return `${e.status} ${e.problem?.code ?? ""}: ${e.message}`.replace(" :", ":");
  }
  if (e instanceof TypeError) return `Network error: ${e.message}. Is the server running and is CORS allowing this origin?`;
  return e instanceof Error ? e.message : String(e);
}
