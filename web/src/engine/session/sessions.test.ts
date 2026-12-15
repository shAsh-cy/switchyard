import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { STORIES, storyUrl, type StoryId, type StoryInfo } from "../../fixtures/catalog.ts";
import { SwitchState } from "../../gen/constants.ts";
import type { FrameScheduler } from "../playback/controller.ts";
import { FixtureSimEngine } from "../sim/fixtureEngine.ts";
import type { FetchFn, Payment, PaymentRequest } from "../api/sandbox.ts";
import { HANDOFF_MS, HuntSession, type FoundHunt, type HandoffTimer } from "./huntSession.ts";
import { Store } from "./store.ts";
import type { EngineStatus, HuntProgress, HuntRequest, HuntResult, SimEngine } from "../sim/engine.ts";
import { RecorderSession } from "./recorderSession.ts";
import { SandboxSession } from "./sandboxSession.ts";

const source = {
  async load(story: StoryInfo) {
    return new Uint8Array(await readFile(fileURLToPath(storyUrl(story)))).buffer;
  },
};
function story(id: StoryId): StoryInfo {
  const s = STORIES.find((x) => x.id === id);
  if (s === undefined) throw new Error(id);
  return s;
}
const bug = story("bug");
const bugMutation = bug.mutations[0] ?? "M09";
const noFrames: FrameScheduler = { request: () => 1, cancel: () => undefined };
const engine = () => new FixtureSimEngine({ source });

describe("RecorderSession", () => {
  it("loads a story at a deep-linked playhead and payment", async () => {
    const s = new RecorderSession(engine(), noFrames);
    await s.load({ seed: 1n, profile: "calm", mutations: [] }, { at: 20, txn: 1n });
    expect(s.status.get().kind).toBe("ready");
    expect(s.cursor.get()).toMatchObject({ seq: 20, selectedTxn: 1n, playing: false });
  });

  it("reports a seed the engine cannot run as an error state", async () => {
    const s = new RecorderSession(engine(), noFrames);
    await s.load({ seed: 77n, profile: "calm", mutations: [] });
    const st = s.status.get();
    expect(st.kind).toBe("error");
    if (st.kind === "error") expect(st.message).toMatch(/WebAssembly simulator/);
  });

  it("freezes on the violation with an explanation and steps back to its cause", async () => {
    const s = new RecorderSession(engine(), noFrames);
    await s.load(bug);
    const run = s.run;
    if (run === null) throw new Error("not loaded");
    const v = run.index.violations[0] ?? 0;
    run.controller.seek(v);
    expect(s.cursor.get().frozenOn).toBe(v);
    expect(s.focus.get()).toBe(v);
    expect(s.chain.get()).toBe(true);
    expect(s.explanation()?.text.headline).toMatch(/Credit applied after the debit was voided/);
    s.stepToCause();
    expect(s.cursor.get().seq).toBe(run.decoder.causeSeq(v));
    expect(s.focus.get()).toBe(run.decoder.causeSeq(v));
  });

  it("selects an event picked in any view: the playhead moves to it and it is in focus", async () => {
    const s = new RecorderSession(engine(), noFrames);
    s.select(5);
    expect(s.focus.get()).toBeNull();
    await s.load({ seed: 1n, profile: "calm", mutations: [] }, { txn: 1n });
    s.select(12);
    expect(s.cursor.get().seq).toBe(12);
    expect(s.focus.get()).toBe(12);
  });

  it("computes state incrementally and after backward seeks", async () => {
    const s = new RecorderSession(engine(), noFrames);
    const timeout = story("timeout");
    await s.load(timeout);
    const end = s.run?.decoder.length ?? 0;
    const a = s.stateAt(10).seq;
    const b = s.stateAt(30).seq;
    const c = s.stateAt(5).seq;
    expect([a, b, c]).toEqual([10, 30, 5]);
    expect(s.stateAt(end).txns.get(timeout.focusTxn)?.switchState).toBe(SwitchState.SwitchReversed);
  });
});

describe("HuntSession", () => {
  it("publishes progress and the found trace", async () => {
    const h = new HuntSession(engine());
    const kinds: string[] = [];
    h.status.subscribe(() => kinds.push(h.status.get().kind));
    const r = await h.start({ mutation: bugMutation, profile: bug.profile });
    expect(r.kind).toBe("found");
    expect(kinds[0]).toBe("running");
    if (r.kind !== "found") return;
    // The fixture engine reads the invariant from the bundled trace's violation.
    expect(r.violation).toEqual({ seed: bug.seed, invariant: bug.recorded.violation?.invariantId });
    expect(r.progress.lanes).toHaveLength(1);
    expect(r.progress.lanes?.[0]).toMatchObject({ first: null, found: bug.seed, done: true });
  });

  it("reports cancellation", async () => {
    const h = new HuntSession(engine());
    const p = h.start({ mutation: bugMutation, profile: bug.profile });
    h.cancel();
    expect((await p).kind).toBe("cancelled");
  });

  /** A timer that runs only when told, recording its delays. */
  function manualTimer(): HandoffTimer & { readonly delays: number[]; fire(): void; readonly pending: number } {
    const due: (() => void)[] = [];
    const delays: number[] = [];
    return {
      delays,
      get pending() {
        return due.length;
      },
      start(fn, ms) {
        delays.push(ms);
        due.push(fn);
        return () => {
          const i = due.indexOf(fn);
          if (i >= 0) due.splice(i, 1);
        };
      },
      fire() {
        for (const fn of due.splice(0)) fn();
      },
    };
  }

  it("hands a found violation on after HANDOFF_MS, once", async () => {
    const timer = manualTimer();
    const h = new HuntSession(engine(), timer);
    const opened: FoundHunt[] = [];
    const r = await h.start({ mutation: bugMutation, profile: bug.profile }, (f) => opened.push(f));
    expect(h.handoff.get()).toBe(r);
    expect(timer.delays).toEqual([HANDOFF_MS]);
    expect(opened).toEqual([]);
    timer.fire();
    expect(opened).toEqual([r]);
    expect(h.handoff.get()).toBeNull();
  });

  it("cancels the handoff when the reader stays, cancels, or starts another hunt", async () => {
    for (const leave of ["stay", "cancel", "restart"] as const) {
      const timer = manualTimer();
      const h = new HuntSession(engine(), timer);
      const opened: FoundHunt[] = [];
      await h.start({ mutation: bugMutation, profile: bug.profile }, (f) => opened.push(f));
      if (leave === "stay") h.stay();
      if (leave === "cancel") h.cancel();
      const again = leave === "restart" ? h.start({ mutation: bugMutation, profile: "calm" }) : null;
      expect(h.handoff.get(), leave).toBeNull();
      expect(timer.pending, leave).toBe(0);
      await again;
      timer.fire();
      expect(opened, leave).toEqual([]);
    }
  });

  it("hands on with the window's timer by default, and stay() clears it", async () => {
    vi.useFakeTimers();
    try {
      for (const stay of [false, true]) {
        const h = new HuntSession(engine());
        const opened: FoundHunt[] = [];
        const run = h.start({ mutation: bugMutation, profile: bug.profile }, (f) => opened.push(f));
        await vi.advanceTimersByTimeAsync(0);
        await run;
        if (stay) h.stay();
        await vi.advanceTimersByTimeAsync(HANDOFF_MS - 1);
        expect(opened).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(1);
        expect(opened, String(stay)).toHaveLength(stay ? 0 : 1);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("finds without a handoff when none is given", async () => {
    const timer = manualTimer();
    const h = new HuntSession(engine(), timer);
    expect((await h.start({ mutation: bugMutation, profile: bug.profile })).kind).toBe("found");
    expect(h.handoff.get()).toBeNull();
    expect(timer.delays).toEqual([]);
  });

  /** An engine whose hunts report the lanes given, one report per call of next(), and whose worker count can grow. */
  function laneEngine() {
    const status = new Store<EngineStatus>({ state: "loading" });
    let workers = 1;
    let report: ((p: HuntProgress) => void) | null = null;
    let finish: ((r: HuntResult) => void) | null = null;
    const e: SimEngine = {
      get capabilities() {
        return { kind: "wasm", anySeed: true, maxWorkers: workers } as const;
      },
      status,
      stories: () => [],
      replay: () => Promise.reject(new Error("unused")),
      hunt: (_req: HuntRequest, onProgress) =>
        new Promise((resolve) => {
          report = onProgress;
          finish = resolve;
        }),
    };
    return {
      e,
      grow(n: number) {
        workers = n;
        status.set({ state: "ready", detail: "grown" });
      },
      next(explored: number) {
        const lanes = [{ first: 1n, step: 1n, explored, found: null, foundIndex: null, done: false }];
        report?.({ seedsExplored: explored, seedsPerSecond: 1, workers: 1, elapsedMs: explored, lanes });
        return lanes;
      },
      end(lanes: HuntProgress["lanes"]) {
        finish?.({ found: false, progress: { seedsExplored: 9, seedsPerSecond: 1, workers: 1, elapsedMs: 9, lanes }, reason: "none" });
      },
    };
  }

  it("publishes idle lanes per worker, then each report's lanes with the report before", async () => {
    const x = laneEngine();
    const h = new HuntSession(x.e);
    expect(h.lanes.get().current).toHaveLength(1);
    const idle = h.lanes.get();
    // Unrelated status changes keep the same idle lanes.
    x.grow(1);
    expect(h.lanes.get()).toBe(idle);
    x.grow(3);
    expect(h.lanes.get().current.map((l) => l.first)).toEqual([1n, 2n, 3n]);
    expect(h.lanes.get().previous).toBeUndefined();

    const run = h.start({ mutation: bugMutation, profile: "swarm" });
    const first = x.next(5);
    expect(h.lanes.get().current).toBe(first);
    const second = x.next(9);
    expect(h.lanes.get()).toEqual({ current: second, previous: first });
    x.end(second);
    await run;
    // A finished hunt keeps its last lanes on the board.
    expect(h.lanes.get().current).toBe(second);
  });
});

describe("SandboxSession", () => {
  it("is unconfigured without an API URL", async () => {
    const s = new SandboxSession({ baseUrl: undefined, fetch: () => Promise.reject(new Error("unused")) });
    await s.connect();
    expect(s.state.get().connection.kind).toBe("unconfigured");
  });

  it("shows a waking state while a cold server starts", async () => {
    let release: () => void = () => undefined;
    const fetchFn: FetchFn = () =>
      new Promise((resolve) => {
        release = () => {
          resolve(new Response('{"status":"ok"}', { status: 200 }));
        };
      });
    const s = new SandboxSession({ baseUrl: "http://x", fetch: fetchFn, wakingAfterMs: 5 });
    const done = s.connect();
    await new Promise((r) => setTimeout(r, 20));
    expect(s.state.get().connection.kind).toBe("waking");
    release();
    await done;
    expect(s.state.get().connection.kind).toBe("online");
  });

  /**
   * A clock whose waits resolve at once and advance time by the delay, and
   * whose repeating callbacks run only on tick().
   */
  function fakeClock() {
    let t = 0;
    const waits: number[] = [];
    const repeating = new Set<() => void>();
    return {
      waits,
      repeating,
      tick(ms: number) {
        t += ms;
        for (const fn of [...repeating]) fn();
      },
      clock: {
        now: () => t,
        wait: (ms: number) => {
          waits.push(ms);
          t += ms;
          return Promise.resolve();
        },
        every: (_ms: number, fn: () => void) => {
          repeating.add(fn);
          return () => {
            repeating.delete(fn);
          };
        },
      },
    };
  }

  /** Records every connection state the session passes through. */
  function kinds(s: SandboxSession): string[] {
    const seen: string[] = [];
    s.state.subscribe(() => {
      const k = s.state.get().connection.kind;
      if (seen.at(-1) !== k) seen.push(k);
    });
    return seen;
  }

  const ok = () => Promise.resolve(new Response('{"status":"ok"}', { status: 200 }));
  const refused = () => Promise.reject(new TypeError("Failed to fetch"));

  it("retries a refused health check with backoff while the server wakes", async () => {
    let failures = 3;
    const fetchFn: FetchFn = () => (failures-- > 0 ? refused() : ok());
    const { clock, waits } = fakeClock();
    const s = new SandboxSession({ baseUrl: "http://x", fetch: fetchFn, clock, wakeWindowMs: 60_000 });
    const seen = kinds(s);
    await s.connect();
    expect(seen).toEqual(["checking", "waking", "online"]);
    expect(waits).toEqual([2000, 4000, 8000]);
  });

  it("reports unreachable once the wake window has passed, and retries on request", async () => {
    let up = false;
    const fetchFn: FetchFn = () => (up ? ok() : refused());
    const { clock, waits } = fakeClock();
    const s = new SandboxSession({ baseUrl: "http://x", fetch: fetchFn, clock, wakeWindowMs: 60_000 });
    const seen = kinds(s);
    await s.connect();
    expect(seen).toEqual(["checking", "waking", "offline"]);
    expect(waits).toEqual([2000, 4000, 8000, 15_000, 15_000, 15_000]);
    expect(waits.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(60_000);
    const c = s.state.get().connection;
    expect(c.kind === "offline" ? c.message : "").toBe("No answer from http://x/healthz after 59 s.");

    up = true;
    await s.connect();
    expect(seen).toEqual(["checking", "waking", "offline", "checking", "online"]);
  });

  /** A host starting the server: every request before `upAt` on the clock gets `asleep`, later ones the server. */
  function coldHost(clock: { now(): number }, upAt: number, asleep: () => Promise<Response>) {
    const calls: string[] = [];
    const fetchFn: FetchFn = (url, init) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      return clock.now() < upAt ? asleep() : ok();
    };
    return { calls, fetchFn };
  }

  for (const [name, asleep] of [
    ["502", () => Promise.resolve(new Response("<html>Bad Gateway</html>", { status: 502 }))],
    ["503", () => Promise.resolve(new Response("<html>Service Unavailable</html>", { status: 503 }))],
    ["refused", refused],
  ] as const) {
    it(`waits out a cold start answered with ${name} for 45 s, counting attempts, with health checks only`, async () => {
      const { clock, waits } = fakeClock();
      const host = coldHost(clock, 45_000, asleep);
      const s = new SandboxSession({ baseUrl: "http://x", fetch: host.fetchFn, clock });
      const attempts: number[] = [];
      s.state.subscribe(() => {
        const c = s.state.get().connection;
        if (c.kind === "waking" && attempts.at(-1) !== c.attempt) attempts.push(c.attempt);
      });
      const seen = kinds(s);
      await s.connect();
      expect(seen).toEqual(["checking", "waking", "online"]);
      expect(waits).toEqual([2000, 4000, 8000, 15_000, 15_000, 15_000]);
      expect(attempts).toEqual([1, 2, 3, 4, 5, 6, 7]);
      expect(host.calls).toEqual(Array<string>(7).fill("GET http://x/healthz"));
    });
  }

  it("abandons a health check the host holds past the attempt timeout, and retries", async () => {
    let held = 2;
    const calls: string[] = [];
    const fetchFn: FetchFn = (url, init) => {
      calls.push(url);
      if (held-- <= 0) return ok();
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("The operation was aborted.", "AbortError"));
        });
      });
    };
    const { clock } = fakeClock();
    const s = new SandboxSession({ baseUrl: "http://x", fetch: fetchFn, clock, attemptTimeoutMs: 5 });
    const seen = kinds(s);
    await s.connect();
    expect(seen).toEqual(["checking", "waking", "online"]);
    expect(calls).toHaveLength(3);
  });

  const sandboxBody = { sandbox_id: "sb", api_key: "sk_sbx_1_2", expires_at: "2026-01-02T00:00:00Z", accounts: [{ id: "acc_a", bank: "bank1", label: "Asha", available: 1000 }] };
  const completed: Payment = {
    id: "txn_0000000000000001", status: "COMPLETED", payer: "acc_a", payee: "acc_b", amount: 100,
    created_at: "2026-01-01T00:00:00Z", transitions: [{ state: "COMPLETED", at: "2026-01-01T00:00:00Z" }],
  };
  const account = { id: "acc_a", bank: "bank1", label: "Asha", available: 900, held: 0 };
  const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));

  it("sends one request per action, and repeats a payment that got no answer with the same Idempotency-Key", async () => {
    const posts: string[] = [];
    let host: "up" | "asleep" = "up";
    const fetchFn: FetchFn = (url, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (init?.method === "POST" && url.includes("/v1/payments")) posts.push(headers["Idempotency-Key"] ?? "");
      if (url.endsWith("/healthz")) return ok();
      if (url.endsWith("/v1/sandboxes")) return json(sandboxBody, 201);
      if (url.endsWith("/v1/accounts")) return json({ accounts: [account] });
      return host === "asleep" ? Promise.resolve(new Response("<html>Bad Gateway</html>", { status: 502 })) : json(completed);
    };
    let n = 0;
    const s = new SandboxSession({ baseUrl: "http://x", fetch: fetchFn, newKey: () => `k${String(++n)}` });
    await s.connect();
    await s.createSandbox();
    const req: PaymentRequest = { payer: "acc_a", payee: "acc_b", amount: 100, scenario: "none" };

    // The server was stopped while the page was open: the host answers 502 in its place.
    host = "asleep";
    await s.sendPayment(req);
    expect(posts).toEqual(["k1"]);
    const err = s.state.get().error;
    expect(err?.kind).toBe("network");
    expect(err?.status).toBe(502);
    expect(err?.detail).toContain("reuses its Idempotency-Key");
    // The session checks the server again instead of reporting it connected.
    await vi.waitFor(() => {
      expect(s.state.get().connection.kind).toBe("online");
    });

    // The same payment again carries the same key, so the server cannot make it twice.
    host = "up";
    await s.sendPayment(req);
    expect(posts).toEqual(["k1", "k1"]);
    expect(s.state.get().payment?.status).toBe("COMPLETED");
    expect(s.state.get().error).toBeNull();

    // Once answered, the same request is a new payment with a new key, as is a different one.
    await s.sendPayment(req);
    await s.sendPayment({ ...req, amount: 200 });
    expect(posts).toEqual(["k1", "k1", "k2", "k3"]);
  });

  it("gives a payment the server refused a new key when sent again", async () => {
    const posts: string[] = [];
    const problem = { type: "about:blank", title: "Unprocessable", status: 422, code: "validation_failed", detail: "amount must be at most 10000000000" };
    const fetchFn: FetchFn = (url, init) => {
      if (url.endsWith("/v1/sandboxes")) return json(sandboxBody, 201);
      posts.push(((init?.headers ?? {}) as Record<string, string>)["Idempotency-Key"] ?? "");
      return json(problem, 422);
    };
    let n = 0;
    const s = new SandboxSession({ baseUrl: "http://x", fetch: fetchFn, newKey: () => `k${String(++n)}` });
    await s.createSandbox();
    const req: PaymentRequest = { payer: "acc_a", payee: "acc_b", amount: 1e12, scenario: "none" };
    await s.sendPayment(req);
    await s.sendPayment(req);
    expect(posts).toEqual(["k1", "k2"]);
  });

  it("does not retry creating a sandbox the host refused", async () => {
    const calls: string[] = [];
    const fetchFn: FetchFn = (url) => {
      calls.push(url);
      return Promise.resolve(new Response("<html>Service Unavailable</html>", { status: 503 }));
    };
    const { clock } = fakeClock();
    const s = new SandboxSession({ baseUrl: "http://x", fetch: fetchFn, clock, wakeWindowMs: 0 });
    await s.createSandbox();
    expect(calls).toEqual(["http://x/v1/sandboxes"]);
    expect(s.state.get().error?.kind).toBe("network");
    expect(s.state.get().sandbox).toBeNull();
  });

  it("makes one request per action: a payment, a status check, a refresh of every balance", async () => {
    const pending: Payment = {
      id: "txn_0000000000000001", status: "PENDING", payer: "acc_a", payee: "acc_b", amount: 100,
      created_at: "2026-01-01T00:00:00Z", transitions: [{ state: "INITIATED", at: "2026-01-01T00:00:00Z" }],
    };
    const done: Payment = { ...pending, status: "COMPLETED", transitions: [...pending.transitions, { state: "COMPLETED", at: "2026-01-01T00:00:01Z" }] };
    const balances = { accounts: [{ id: "acc_a", bank: "bank1", label: "Asha", available: 900, held: 0 }, { id: "acc_b", bank: "bank2", label: "Ravi", available: 1100, held: 0 }] };
    const bodies: unknown[] = [
      { sandbox_id: "sb", api_key: "sk_sbx_1_2", expires_at: "2026-01-02T00:00:00Z", accounts: [{ id: "acc_a", bank: "bank1", label: "Asha", available: 1000 }, { id: "acc_b", bank: "bank2", label: "Ravi", available: 1000 }] },
      pending,
      done,
      balances,
    ];
    const fetchFn: FetchFn = () => Promise.resolve(new Response(JSON.stringify(bodies.shift()), { status: 200 }));
    const s = new SandboxSession({ baseUrl: "http://x", fetch: fetchFn, newKey: () => "k1" });
    const sent = () => s.state.get().calls.map((c) => `${c.method} ${c.url}`);
    await s.createSandbox();
    expect(s.state.get().balancesBefore).toBeNull();

    // Sending is the POST alone, which waited on the server; still PENDING, it stays so.
    await s.sendPayment({ payer: "acc_a", payee: "acc_b", amount: 100, scenario: "none" });
    expect(sent()).toEqual(["POST http://x/v1/sandboxes", "POST http://x/v1/payments?wait=10s"]);
    expect(s.state.get().payment?.status).toBe("PENDING");
    expect(s.state.get().busy).toBeNull();
    // The balances shown were read before the payment.
    expect(s.state.get().balancesBefore).toBe(pending.id);
    expect(s.state.get().accounts[0]?.available).toBe(1000);

    // Check status is one GET.
    await s.checkStatus();
    expect(sent().slice(2)).toEqual(["GET http://x/v1/payments/txn_0000000000000001?wait=10s"]);
    expect(s.state.get().payment?.status).toBe("COMPLETED");

    // Refresh is one GET for every account.
    await s.refreshAccounts();
    expect(sent().slice(3)).toEqual(["GET http://x/v1/accounts"]);
    const st = s.state.get();
    expect(st.accounts.map((a) => a.available)).toEqual([900, 1100]);
    expect(st.balancesBefore).toBeNull();
    expect(st.calls.map((c) => c.status)).toEqual([200, 200, 200, 200]);
    expect(st.busy).toBeNull();
  });

  it("does not check the status of a payment it no longer shows", async () => {
    const calls: string[] = [];
    const fetchFn: FetchFn = (url) => {
      calls.push(url);
      return json(sandboxBody, 201);
    };
    const s = new SandboxSession({ baseUrl: "http://x", fetch: fetchFn });
    await s.checkStatus();
    await s.refreshAccounts();
    expect(calls).toEqual([]);
    await s.createSandbox();
    await s.checkStatus();
    expect(calls).toEqual(["http://x/v1/sandboxes"]);
  });

  it("counts down a refusal's Retry-After and the seconds a server has been waking, on its clock", async () => {
    const problem = { type: "about:blank", title: "Too Many Requests", status: 429, code: "rate_limited", detail: "slow down" };
    const fetchFn: FetchFn = () => Promise.resolve(new Response(JSON.stringify(problem), { status: 429, headers: { "Retry-After": "3" } }));
    const fake = fakeClock();
    const s = new SandboxSession({ baseUrl: "http://x", fetch: fetchFn, clock: fake.clock });
    expect(s.seconds.get().retryWait).toBe(0);
    await s.createSandbox();
    expect(s.seconds.get().retryWait).toBe(3);
    expect(fake.repeating.size).toBe(1);
    fake.tick(1000);
    expect(s.seconds.get().retryWait).toBe(2);
    fake.tick(2000);
    expect(s.seconds.get().retryWait).toBe(0);
    // Done counting, the clock stops.
    expect(fake.repeating.size).toBe(0);

    s.state.set({ ...s.state.get(), error: null, connection: { kind: "waking", startedAt: fake.clock.now(), attempt: 1, windowMs: 5000 } });
    expect(s.seconds.get().waking).toBe(0);
    fake.tick(2000);
    expect(s.seconds.get().waking).toBe(2);
    // The count stops at the window.
    fake.tick(9000);
    expect(s.seconds.get().waking).toBe(5);
    s.state.set({ ...s.state.get(), connection: { kind: "online" } });
    expect(s.seconds.get().waking).toBe(0);
    expect(fake.repeating.size).toBe(0);
    expect(s.seconds.get().now).toBe(fake.clock.now());
  });

  it("starts the call history again with each new sandbox and records refused calls", async () => {
    const sandbox = (id: string) => ({ sandbox_id: id, api_key: "sk_sbx_1_2", expires_at: "2026-01-02T00:00:00Z", accounts: [{ id: `acc_${id}`, bank: "bank1", label: "Asha", available: 1000 }] });
    const problem = { type: "about:blank", title: "Unprocessable", status: 422, code: "validation_failed", detail: "payer and payee are the same" };
    const replies: Response[] = [
      new Response(JSON.stringify(sandbox("one")), { status: 201 }),
      new Response(JSON.stringify(problem), { status: 422 }),
      new Response(JSON.stringify(sandbox("two")), { status: 201 }),
    ];
    const fetchFn: FetchFn = () => Promise.resolve(replies.shift() ?? new Response("", { status: 500 }));
    const s = new SandboxSession({ baseUrl: "http://x", fetch: fetchFn, newKey: () => "k1" });
    await s.createSandbox();
    await s.sendPayment({ payer: "acc_one", payee: "acc_one", amount: 100, scenario: "none" });
    expect(s.state.get().calls.map((c) => `${c.method} ${c.url} ${String(c.status)}`)).toEqual([
      "POST http://x/v1/sandboxes 201",
      "POST http://x/v1/payments?wait=10s 422",
    ]);
    await s.createSandbox();
    expect(s.state.get().sandbox?.sandbox_id).toBe("two");
    expect(s.state.get().calls.map((c) => `${c.method} ${c.url} ${String(c.status)}`)).toEqual(["POST http://x/v1/sandboxes 201"]);
  });
});
