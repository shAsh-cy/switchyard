import { describe, expect, it } from "vitest";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import { ApiError, SandboxApi, curlDisplay, curlFor, type ApiCall, type FetchFn, type Payment } from "./sandbox.ts";
import { paymentTxn, transitionsTrace } from "./transitionsTrace.ts";

const payment = (status: Payment["status"], states: Payment["transitions"][number]["state"][]): Payment => ({
  id: "txn_00000000000000ab",
  status,
  payer: "acc_0300000000000010",
  payee: "acc_0400000000000011",
  amount: 50000,
  created_at: "2026-01-01T00:00:00.000Z",
  transitions: states.map((state, i) => ({ state, at: `2026-01-01T00:00:00.${String(i * 5).padStart(3, "0")}Z` })),
});

function fakeFetch(responses: { status: number; body: unknown }[]): { fn: FetchFn; urls: string[]; inits: RequestInit[] } {
  const urls: string[] = [];
  const inits: RequestInit[] = [];
  const fn: FetchFn = (url, init) => {
    urls.push(url);
    inits.push(init ?? {});
    const r = responses.shift();
    if (r === undefined) return Promise.reject(new Error("no response"));
    return Promise.resolve(new Response(JSON.stringify(r.body), { status: r.status }));
  };
  return { fn, urls, inits };
}

describe("SandboxApi", () => {
  it("sends payments with an idempotency key, bearer auth, and a wait", async () => {
    const f = fakeFetch([{ status: 200, body: payment("PENDING", ["INITIATED"]) }]);
    const calls: ApiCall[] = [];
    const api = new SandboxApi("http://localhost:8080/", f.fn, (c) => calls.push(c));
    await api.createPayment("sk_sbx_a_b", "key-1", { payer: "acc_1", payee: "acc_2", amount: 100, scenario: "credit_timeout" });
    expect(f.urls[0]).toBe("http://localhost:8080/v1/payments?wait=5s");
    expect(f.inits[0]?.headers).toMatchObject({ Authorization: "Bearer sk_sbx_a_b", "Idempotency-Key": "key-1" });
    expect(calls).toHaveLength(1);
  });

  it("long-polls with GET ?wait=5s until terminal, without timers", async () => {
    const f = fakeFetch([
      { status: 200, body: payment("PENDING", ["INITIATED", "DEBIT_RESERVED"]) },
      { status: 200, body: payment("REVERSED", ["INITIATED", "DEBIT_RESERVED", "CREDIT_UNCERTAIN", "REVERSAL_PENDING", "REVERSED"]) },
    ]);
    const api = new SandboxApi("http://x", f.fn);
    const seen: string[] = [];
    const done = await api.untilTerminal("k", payment("PENDING", ["INITIATED"]), (p) => seen.push(p.status));
    expect(done.status).toBe("REVERSED");
    expect(seen).toEqual(["PENDING", "REVERSED"]);
    expect(f.urls).toEqual(["http://x/v1/payments/txn_00000000000000ab?wait=5s", "http://x/v1/payments/txn_00000000000000ab?wait=5s"]);
  });

  it("raises problem details as ApiError", async () => {
    const f = fakeFetch([{ status: 429, body: { type: "about:blank", title: "Too many", status: 429, code: "rate_limited", detail: "slow down" } }]);
    const api = new SandboxApi("http://x", f.fn);
    const err = await api.createSandbox().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).problem?.code).toBe("rate_limited");
    expect((err as ApiError).message).toBe("slow down");
  });

  it("reports health false on network failure", async () => {
    const api = new SandboxApi("http://x", () => Promise.reject(new TypeError("fetch failed")));
    expect(await api.health()).toBe(false);
  });

  /** A fetch that never answers, and rejects as fetch does when its signal aborts. */
  const hanging: FetchFn = (_url, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        reject(new DOMException("The operation was aborted.", "AbortError"));
      });
    });

  it("reports health false when the host answers in place of the server", async () => {
    // A gateway error page while the host starts the server, and a loading page that is not JSON.
    for (const r of [new Response("<html>Bad Gateway</html>", { status: 502 }), new Response("<html>Service waking up</html>", { status: 200 })]) {
      const api = new SandboxApi("http://x", () => Promise.resolve(r));
      expect(await api.health()).toBe(false);
    }
  });

  it("reports health false when a check goes unanswered for its timeout", async () => {
    const api = new SandboxApi("http://x", hanging);
    expect(await api.health(undefined, 5)).toBe(false);
  });

  it("throws when the caller aborts a health check", async () => {
    const api = new SandboxApi("http://x", hanging);
    const abort = new AbortController();
    const check = api.health(abort.signal, 60_000);
    abort.abort();
    await expect(check).rejects.toThrow("aborted");
  });
});

describe("curlFor", () => {
  it("shows the equivalent command without the API key", () => {
    const cmd = curlFor({
      method: "POST",
      url: "http://localhost:8080/v1/payments?wait=5s",
      headers: { Authorization: "Bearer sk_sbx_secret", "Idempotency-Key": "k'1" },
      body: '{"amount":100}',
    });
    expect(cmd).toBe(
      `curl -sS -X POST -H "Authorization: Bearer $SWITCHYARD_API_KEY" -H 'Idempotency-Key: k'\\''1' -d '{"amount":100}' 'http://localhost:8080/v1/payments?wait=5s'`,
    );
    expect(cmd).not.toContain("sk_sbx_secret");
  });

  it("breaks a long command into one option per line with backslash continuations", () => {
    const call: ApiCall = {
      method: "POST",
      url: "http://localhost:8080/v1/payments?wait=5s",
      headers: { Authorization: "Bearer sk_sbx_secret", "Idempotency-Key": "k1" },
      body: '{"amount":100}',
    };
    expect(curlDisplay(call)).toBe(
      [
        "curl -sS -X POST \\",
        `  -H "Authorization: Bearer $SWITCHYARD_API_KEY" \\`,
        "  -H 'Idempotency-Key: k1' \\",
        `  -d '{"amount":100}' \\`,
        "  'http://localhost:8080/v1/payments?wait=5s'",
      ].join("\n"),
    );
    // Joining the continuations gives back the one-line command.
    expect(curlDisplay(call).replaceAll(" \\\n  ", " ")).toBe(curlFor(call));
    const short: ApiCall = { method: "GET", url: "http://x/healthz", headers: {} };
    expect(curlDisplay(short)).toBe(curlFor(short));
  });
});

describe("transitionsTrace", () => {
  it("encodes the transition history as switch transitions", () => {
    const d = new BinaryTraceDecoder(transitionsTrace(payment("COMPLETED", ["INITIATED", "DEBIT_RESERVED", "CREDIT_POSTED", "COMPLETED"])));
    expect(d.length).toBe(4);
    expect([1, 2, 3, 4].map((s) => d.stateTo(s))).toEqual([1, 2, 3, 6]);
    expect([1, 2, 3, 4].map((s) => d.stateFrom(s))).toEqual([0, 1, 2, 3]);
    expect(d.timeNs(2)).toBe(5_000_000);
    expect(d.txn(1)).toBe(0xabn);
    expect(d.header.bankCount).toBe(3);
  });

  it("parses payment ids", () => {
    expect(paymentTxn("txn_00000000000000ff")).toBe(255n);
    expect(paymentTxn("bogus")).toBe(0n);
  });
});
