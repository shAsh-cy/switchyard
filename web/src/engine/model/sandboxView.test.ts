import { describe, expect, it } from "vitest";
import { SCENARIOS, type AccountSummary, type ApiCall, type Payment, type SwitchStateName } from "../api/sandbox.ts";
import { EXAMPLE_PAYMENT, EXAMPLE_REQUEST, LOCAL_API_URL, LOCAL_STEPS, accountOption, amountError, curlLog, defaultPayee, formatAmountField, formatOffsets, parseAmount, parseCause, paymentJson, paymentSequence, requestFor, scenarioNames, sentence, timerWords, trailBehind } from "./sandboxView.ts";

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
    expect(parseCause("ReserveReply RESERVED from bank1")).toEqual({ kind: "message", label: "ReserveReply RESERVED", from: "bank1", reply: true });
    expect(parseCause("Pay from psp")).toEqual({ kind: "message", label: "Pay", from: "psp", reply: false });
    // A reply by its message kind, not by its wording: a name that is no message kind is no reply.
    expect(parseCause("StatusReply COMPLETED from switch")).toMatchObject({ reply: true });
    expect(parseCause("EarlyReply from bank1")).toMatchObject({ reply: false });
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
    expect(s.sameTime).toBe(false);
  });

  it("reads a credit_result_lost payment as the server answers it: the credit deadline 2 s after the reserve", () => {
    // The response of POST /v1/payments?wait=5s for this scenario from the dev server, as served. The server writes
    // RFC 3339 times to the microsecond with trailing zeros cut ("…25.82816Z"), and its PSP may stamp INITIATED a few
    // microseconds before created_at. A server that stamped transitions with the wall clock could show "+14211.9491 s"
    // here if the host's clock stepped forward during the 2 s wait, so it stamps them with a steady clock
    // (internal/runtime SteadyTime).
    const lost = {
      id: "txn_0000000100000001", status: "COMPLETED", payer: "a1", payee: "b1", amount: 50000, scenario: "credit_result_lost",
      created_at: "2026-12-09T07:54:23.826695Z",
      transitions: [
        { state: "INITIATED", at: "2026-12-09T07:54:23.826633Z", cause: "Pay from psp" },
        { state: "DEBIT_RESERVED", at: "2026-12-09T07:54:23.826956Z", cause: "ReserveReply RESERVED from bank1" },
        { state: "CREDIT_UNCERTAIN", at: "2026-12-09T07:54:25.828106Z", cause: "timer CreditDeadline" },
        { state: "CREDIT_POSTED", at: "2026-12-09T07:54:25.82816Z", cause: "CancelReply ALREADY_CREDITED from bank2" },
        { state: "COMPLETED", at: "2026-12-09T07:54:25.82819Z", cause: "CommitReply COMMITTED from bank1" },
      ],
    } as Payment;
    const s = paymentSequence(lost, accounts);
    expect(s.rows.map((r) => r.state)).toEqual(["INITIATED", "DEBIT_RESERVED", "CREDIT_UNCERTAIN", "CREDIT_POSTED", "COMPLETED"]);
    expect(s.rows.map((r) => r.ms)).toEqual([0, 0.261, 2001.411, 2001.465, 2001.495]);
    expect(s.rows[2]?.inferred).toEqual({ label: "Credit, every reply lost", to: "bank2" });
    expect(formatOffsets(s.rows.map((r) => r.ms))).toEqual(["+0.00000 s", "+0.00026 s", "+2.00141 s", "+2.00147 s", "+2.00149 s"]);
  });

  it("measures to the microsecond and notes when every row has one time", () => {
    const at = (us: string) => `2026-12-04T10:00:00.000${us}Z`;
    const fast = { ...p, created_at: at("000"), transitions: [
      { state: "INITIATED", at: at("000"), cause: "Pay from psp" },
      { state: "DEBIT_RESERVED", at: at("412"), cause: "ReserveReply RESERVED from bank1" },
    ] } as Payment;
    expect(paymentSequence(fast, accounts).rows.map((r) => r.ms)).toEqual([0, 0.412]);
    const same = { ...fast, transitions: fast.transitions.map((t) => ({ ...t, at: at("000") })) };
    expect(paymentSequence(same, accounts).sameTime).toBe(true);
  });

  it("infers the request behind each reply, and the unanswered Credit when the credit deadline fires", () => {
    // The Credit the deadline gave up on is the scenario's message, drawn as inferred to the payee's bank.
    expect(paymentSequence(p, accounts).rows.map((r) => r.inferred?.label ?? null)).toEqual([null, "DebitReserve", "Credit, no reply", "CreditCancel"]);
    expect(paymentSequence(p, accounts).rows[2]?.inferred?.to).toBe("bank2");
    expect(paymentSequence({ ...p, scenario: "credit_timeout" }, accounts).rows[2]?.inferred?.label).toBe("Credit, held in transit");
    expect(paymentSequence({ ...p, scenario: "credit_result_lost" }, accounts).rows[2]?.inferred?.label).toBe("Credit, every reply lost");
  });

  it("has a lane for the PSP, the switch, and each bank involved", () => {
    expect(paymentSequence(p, accounts).lanes).toEqual(["psp", "switch", "bank1", "bank2"]);
    expect(paymentSequence({ ...p, payee: "c1", transitions: [] }, accounts).lanes).toEqual(["psp", "switch", "bank1", "bank3"]);
  });
});

describe("trailBehind", () => {
  const at = "2026-01-01T00:00:00Z";
  const pay = (status: Payment["status"], states: SwitchStateName[]): Payment => ({
    id: "txn_1", status, payer: "a", payee: "b", amount: 1, created_at: at, transitions: states.map((state) => ({ state, at })),
  });

  it("names the state a decided payment's trail stops at before a terminal state", () => {
    expect(trailBehind(pay("COMPLETED", ["INITIATED", "DEBIT_RESERVED", "CREDIT_POSTED"]))).toBe("CREDIT_POSTED");
  });

  it("is null for a complete trail, a pending payment, or no trail", () => {
    expect(trailBehind(pay("COMPLETED", ["INITIATED", "DEBIT_RESERVED", "CREDIT_POSTED", "COMPLETED"]))).toBeNull();
    expect(trailBehind(pay("REVERSED", ["INITIATED", "DEBIT_RESERVED", "CREDIT_UNCERTAIN", "REVERSED"]))).toBeNull();
    expect(trailBehind(pay("FAILED", ["INITIATED", "FAILED"]))).toBeNull();
    expect(trailBehind(pay("PENDING", ["INITIATED", "DEBIT_RESERVED"]))).toBeNull();
    expect(trailBehind(pay("COMPLETED", []))).toBeNull();
  });
});

describe("formatOffsets", () => {
  it("adds decimals, the same for every row, until rows at different times read differently", () => {
    expect(formatOffsets([0, 2000, 2004])).toEqual(["+0.000 s", "+2.000 s", "+2.004 s"]);
    expect(formatOffsets([0, 2000.123, 2000.124, 2000.124])).toEqual(["+0.000000 s", "+2.000123 s", "+2.000124 s", "+2.000124 s"]);
    expect(formatOffsets([0, 12, 412])).toEqual(["+0 ms", "+12 ms", "+412 ms"]);
    // One unit and one precision for the column.
    expect(formatOffsets([0, 0.126, 2000.7, 2000.31])).toEqual(["+0.0000 s", "+0.0001 s", "+2.0007 s", "+2.0003 s"]);
    expect(formatOffsets([0, 0.412, 1.46])).toEqual(["+0.0 ms", "+0.4 ms", "+1.5 ms"]);
  });
});

describe("requestFor", () => {
  it("infers the request a reply answers from the generated message kinds", () => {
    expect(requestFor(parseCause("ReserveReply RESERVED from bank1"))).toEqual({ label: "DebitReserve", to: "bank1" });
    expect(requestFor(parseCause("CancelReply CANCELLED from bank2"))).toEqual({ label: "CreditCancel", to: "bank2" });
    expect(requestFor(parseCause("CreditReply CREDITED from bank2"))).toEqual({ label: "Credit", to: "bank2" });
    expect(requestFor(parseCause("CommitReply COMMITTED from bank1"))).toEqual({ label: "DebitCommit", to: "bank1" });
  });

  it("infers nothing for a request, a timer, or an unknown message", () => {
    expect(requestFor(parseCause("Pay from psp"))).toBeNull();
    expect(requestFor(parseCause("timer CreditDeadline"))).toBeNull();
    expect(requestFor(parseCause("FooReply from bank1"))).toBeNull();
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

describe("amountError", () => {
  it("names the API's range in INR with grouping, as the form takes it", () => {
    const message = "Amount must be 0.01 to 100,000,000.00 INR.";
    expect(parseAmount("500.00")).toBe(50_000);
    expect(parseAmount("0.5")).toBe(50);
    expect(parseAmount("5,00")).toBeNull();
    expect(amountError(parseAmount("500.00"))).toBeNull();
    expect(amountError(parseAmount("0.01"))).toBeNull();
    expect(amountError(parseAmount("100000000.00"))).toBeNull();
    expect(amountError(parseAmount("100000000.01"))).toBe(message);
    expect(amountError(parseAmount("999999999.00"))).toBe(message);
    expect(amountError(parseAmount("0"))).toBe(message);
    expect(amountError(parseAmount("abc"))).toBe(message);
  });

  it("takes the amount grouped as the help writes it, and groups it when the reader leaves the field", () => {
    expect(parseAmount("100,000,000.00")).toBe(10_000_000_000);
    expect(parseAmount("999,999,999.00")).toBe(99_999_999_900);
    expect(parseAmount("1,000")).toBe(100_000);
    expect(parseAmount("10,00,000.00")).toBeNull();
    expect(parseAmount("1,0000")).toBeNull();
    expect(formatAmountField("999999999.00")).toBe("999,999,999.00");
    expect(formatAmountField("500")).toBe("500.00");
    expect(formatAmountField(" 0.5 ")).toBe("0.50");
    expect(formatAmountField("abc")).toBe("abc");
    expect(amountError(parseAmount(formatAmountField("999999999.00")))).toBe("Amount must be 0.01 to 100,000,000.00 INR.");
  });
});

describe("the unconfigured page's example", () => {
  it("runs the server and the app with the settings they read", () => {
    expect(LOCAL_STEPS).toHaveLength(2);
    const [server, app] = LOCAL_STEPS.map((s) => s.command);
    expect(server).toContain("go run ./cmd/switchyard-server serve -dev");
    // The server allows the Vite dev server's origin, and the app is pointed at the server (main.tsx).
    expect(server).toContain("SWITCHYARD_WEB_ORIGIN=http://localhost:5173");
    expect(app).toContain(`VITE_API_URL=${LOCAL_API_URL}`);
  });

  it("sends the payment the response answers, printed as JSON that parses back", () => {
    expect(EXAMPLE_REQUEST.url).toBe(`${LOCAL_API_URL}/v1/payments`);
    const body: unknown = JSON.parse(EXAMPLE_REQUEST.body ?? "");
    expect(body).toEqual({ payer: EXAMPLE_PAYMENT.payer, payee: EXAMPLE_PAYMENT.payee, amount: EXAMPLE_PAYMENT.amount });
    expect(EXAMPLE_PAYMENT.transitions.map((t) => t.state)).toEqual(["INITIATED", "DEBIT_RESERVED", "CREDIT_POSTED", "COMPLETED"]);
    const text = paymentJson(EXAMPLE_PAYMENT);
    expect(JSON.parse(text)).toEqual(EXAMPLE_PAYMENT);
    expect(text.split("\n")).toHaveLength(9 + 2 * EXAMPLE_PAYMENT.transitions.length + 2);
    expect(text).toContain('    { "state": "INITIATED", "at": "2026-12-10T18:17:26.208756Z",\n      "cause": "Pay from psp" },');
    // Each line fits a half-width column.
    expect(Math.max(...text.split("\n").map((l) => l.length))).toBeLessThanOrEqual(72);
  });
});
