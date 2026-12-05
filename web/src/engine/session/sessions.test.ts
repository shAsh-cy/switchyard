import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { STORIES, storyUrl, type StoryId, type StoryInfo } from "../../fixtures/catalog.ts";
import { SwitchState } from "../../gen/constants.ts";
import type { FrameScheduler } from "../playback/controller.ts";
import { FixtureSimEngine } from "../sim/fixtureEngine.ts";
import type { FetchFn, Payment } from "../api/sandbox.ts";
import { HuntSession } from "./huntSession.ts";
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

  /** A clock whose waits resolve at once and advance time by the delay. */
  function fakeClock() {
    let t = 0;
    const waits: number[] = [];
    return {
      waits,
      clock: {
        now: () => t,
        wait: (ms: number) => {
          waits.push(ms);
          t += ms;
          return Promise.resolve();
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

  it("creates a sandbox, pays, long-polls to terminal, and logs every call", async () => {
    const pending: Payment = {
      id: "txn_0000000000000001", status: "PENDING", payer: "acc_a", payee: "acc_b", amount: 100,
      created_at: "2026-01-01T00:00:00Z", transitions: [{ state: "INITIATED", at: "2026-01-01T00:00:00Z" }],
    };
    const done: Payment = { ...pending, status: "COMPLETED", transitions: [...pending.transitions, { state: "COMPLETED", at: "2026-01-01T00:00:01Z" }] };
    const account = { id: "acc_a", bank: "bank1", label: "Asha", available: 900, held: 0, entries: [] };
    const bodies: unknown[] = [
      { sandbox_id: "sb", api_key: "sk_sbx_1_2", expires_at: "2026-01-02T00:00:00Z", accounts: [{ id: "acc_a", bank: "bank1", label: "Asha", available: 1000 }] },
      pending,
      done,
      account,
    ];
    const fetchFn: FetchFn = () => Promise.resolve(new Response(JSON.stringify(bodies.shift()), { status: 200 }));
    const s = new SandboxSession({ baseUrl: "http://x", fetch: fetchFn, newKey: () => "k1" });
    await s.createSandbox();
    await s.sendPayment({ payer: "acc_a", payee: "acc_b", amount: 100, scenario: "none" });
    const st = s.state.get();
    expect(st.payment?.status).toBe("COMPLETED");
    expect(st.accounts[0]?.available).toBe(900);
    expect(st.calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "POST http://x/v1/sandboxes",
      "POST http://x/v1/payments?wait=5s",
      "GET http://x/v1/payments/txn_0000000000000001?wait=5s",
      "GET http://x/v1/accounts/acc_a",
    ]);
    expect(st.calls.map((c) => c.status)).toEqual([200, 200, 200, 200]);
    expect(st.busy).toBeNull();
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
      "POST http://x/v1/payments?wait=5s 422",
    ]);
    await s.createSandbox();
    expect(s.state.get().sandbox?.sandbox_id).toBe("two");
    expect(s.state.get().calls.map((c) => `${c.method} ${c.url} ${String(c.status)}`)).toEqual(["POST http://x/v1/sandboxes 201"]);
  });
});
