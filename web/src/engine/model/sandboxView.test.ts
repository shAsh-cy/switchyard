import { describe, expect, it } from "vitest";
import { SCENARIOS, type AccountSummary, type ApiCall, type Payment } from "../api/sandbox.ts";
import { accountOption, curlLog, defaultPayee, formatOffset, parseCause, paymentSequence, scenarioNames, sentence, timerWords } from "./sandboxView.ts";

const acct = (id: string, bank: AccountSummary["bank"], label: string, available = 950000): AccountSummary => ({ id, bank, label, available });
const accounts = [acct("a1", "bank1", "bank1 savings"), acct("a2", "bank1", "bank1 current"), acct("b1", "bank2", "bank2 savings"), acct("c1", "bank3", "current")];

describe("timerWords", () => {
  it("names a timer as the recorder does", () => {
    expect(timerWords("CreditDeadline")).toBe("credit deadline");
    expect(timerWords("ReserveDeadline")).toBe("reserve deadline");
    expect(timerWords("retry")).toBe("retry");
  });
});

describe("parseCause", () => {
  it("reads a message with its sender, a timer, and anything else", () => {
    expect(parseCause("ReserveReply RESERVED from bank1")).toEqual({ kind: "message", label: "ReserveReply RESERVED", from: "bank1" });
    expect(parseCause("Pay from psp")).toEqual({ kind: "message", label: "Pay", from: "psp" });
    expect(parseCause("timer CreditDeadline")).toEqual({ kind: "timer", label: "CreditDeadline" });
    expect(parseCause("recovery")).toEqual({ kind: "other", label: "recovery" });
    expect(parseCause(undefined)).toBeNull();
    expect(parseCause(" ")).toBeNull();
  });
});

describe("paymentSequence", () => {
  const p = {
    id: "txn_1",
    status: "REVERSED",
    payer: "a1",
    payee: "b1",
    amount: 50000,
    created_at: "2026-12-04T10:00:00.000Z",
    transitions: [
      { state: "INITIATED", at: "2026-12-04T10:00:00.000Z", cause: "Pay from psp" },
      { state: "CREDIT_UNCERTAIN", at: "2026-12-04T10:00:02.000Z", cause: "timer CreditDeadline" },
      { state: "DEBIT_RESERVED", at: "2026-12-04T10:00:00.001Z", cause: "ReserveReply RESERVED from bank1" },
      { state: "REVERSAL_PENDING", at: "2026-12-04T10:00:02.004Z", cause: "CancelReply CANCELLED from bank2" },
    ],
  } as Payment;

  it("orders the transitions by time and measures them from the payment's creation", () => {
    const s = paymentSequence(p, accounts);
    expect(s.rows.map((r) => r.state)).toEqual(["INITIATED", "DEBIT_RESERVED", "CREDIT_UNCERTAIN", "REVERSAL_PENDING"]);
    expect(s.rows.map((r) => r.ms)).toEqual([0, 1, 2000, 2004]);
  });

  it("has a lane for the PSP, the switch, and each bank involved", () => {
    expect(paymentSequence(p, accounts).lanes).toEqual(["psp", "switch", "bank1", "bank2"]);
    expect(paymentSequence({ ...p, payee: "c1", transitions: [] }, accounts).lanes).toEqual(["psp", "switch", "bank1", "bank3"]);
  });
});

describe("formatOffset", () => {
  it("uses ms below a second and seconds above", () => {
    expect(formatOffset(0)).toBe("+0 ms");
    expect(formatOffset(12.4)).toBe("+12 ms");
    expect(formatOffset(2004)).toBe("+2.00 s");
  });
});

describe("curlLog", () => {
  const get = (id: string): ApiCall => ({ method: "GET", url: `http://x/v1/accounts/${id}`, headers: {} });
  const create: ApiCall = { method: "POST", url: "http://x/v1/sandboxes", headers: {} };
  const pay: ApiCall = { method: "POST", url: "http://x/v1/payments?wait=5s", headers: {}, body: "{}" };

  it("puts the latest payment first and collapses repeated commands", () => {
    const log = curlLog([create, create, get("a"), pay, { method: "GET", url: "http://x/v1/payments/txn_1", headers: {} }, get("a"), get("b")]);
    expect(log[0]?.pinned).toBe(true);
    expect(log[0]?.command).toContain("/v1/payments?wait=5s'");
    const url = (command: string) => command.split("'").at(-2);
    expect(log.slice(1).map((e) => [url(e.command), e.count])).toEqual([
      ["http://x/v1/accounts/b", 1],
      ["http://x/v1/accounts/a", 1],
      ["http://x/v1/payments/txn_1", 1],
      ["http://x/v1/accounts/a", 1],
      ["http://x/v1/sandboxes", 2],
    ]);
  });

  it("collapses a run of identical calls when there is no payment", () => {
    expect(curlLog([create, create, create, create]).map((e) => e.count)).toEqual([4]);
  });

  it("leaves out the page's health checks, answered or not", () => {
    const health = (status: number | null): ApiCall & { status: number | null } => ({ method: "GET", url: "http://x/healthz", headers: {}, status });
    const log = curlLog([{ ...create, status: 201 }, health(200), health(null), { ...get("a"), status: 200 }]);
    expect(log.map((e) => e.command).some((c) => c.includes("healthz"))).toBe(false);
    expect(log).toHaveLength(2);
  });

  it("marks a refused or unanswered call as rejected, and never collapses it into an accepted one", () => {
    const log = curlLog([{ ...create, status: 201 }, { ...pay, status: 202 }, { ...pay, status: 422 }]);
    // The refused payment is the latest one, so it is pinned, and tagged rejected rather than as an accepted payment.
    expect(log.map((e) => [e.pinned, e.rejected, e.status])).toEqual([
      [true, true, 422],
      [false, false, 202],
      [false, false, 201],
    ]);
    expect(curlLog([{ ...create, status: 201 }, { ...create, status: 429 }]).map((e) => [e.rejected, e.count])).toEqual([[true, 1], [false, 1]]);
    expect(curlLog([{ ...get("a"), status: null }])[0]?.rejected).toBe(true);
    // In flight: no outcome yet.
    const inFlight = curlLog([get("a")])[0];
    expect(inFlight).toEqual({ command: inFlight?.command, display: inFlight?.command, count: 1, pinned: false, rejected: false });
  });
});

describe("scenarioNames", () => {
  it("names every scenario the API defines, and nothing else", () => {
    expect(Object.keys(scenarioNames).sort()).toEqual([...SCENARIOS].sort());
    for (const s of SCENARIOS) expect(scenarioNames[s]).not.toMatch(/_/);
  });
});

describe("accounts", () => {
  it("names the bank once", () => {
    expect(accountOption(acct("a1", "bank1", "bank1 savings"))).toBe("bank1 savings (9,500.00)");
    expect(accountOption(acct("c1", "bank3", "current"))).toBe("bank3 current (9,500.00)");
  });

  it("defaults the payee to another bank", () => {
    expect(defaultPayee(accounts, "a1")).toBe("b1");
    expect(defaultPayee([accounts[0], accounts[1]] as AccountSummary[], "a1")).toBe("a2");
    expect(defaultPayee([], "a1")).toBe("");
  });
});

describe("sentence", () => {
  it("capitalises and ends a server message", () => {
    expect(sentence("too many sandboxes created from this address")).toBe("Too many sandboxes created from this address.");
    expect(sentence("Done.")).toBe("Done.");
    expect(sentence("")).toBe("");
  });
});
