import { describe, expect, it } from "vitest";
import { beamTilt, conservationNote, customersFirst, inFlightText, manifests, mergeByAccount, meterFraction, otherAccountsLabel, rolesText, weighbridgeShortText, weighbridgeText, withMinus } from "./ledgerDisplay.ts";
import { newAccountID } from "../../engine/model/ids.ts";
import { NodeID } from "../../gen/constants.ts";
import { bracketX } from "./Scrubber.tsx";

describe("conservation meter", () => {
  it("is empty when nothing drifted", () => {
    expect(meterFraction(0n, 500n)).toBe(0);
  });

  it("scales a drift against the largest payment and caps it at the edge", () => {
    expect(meterFraction(250n, 500n)).toBe(0.5);
    expect(meterFraction(-250n, 500n)).toBe(-0.5);
    expect(meterFraction(10_530_000n, 10_530_000n)).toBe(1);
    expect(meterFraction(9_000n, 500n)).toBe(1);
  });

  it("draws a small drift visibly, and a drift without a reference at full size", () => {
    expect(meterFraction(1n, 1_000_000n)).toBeGreaterThanOrEqual(0.05);
    expect(meterFraction(-7n, 0n)).toBe(-1);
  });
});

describe("ledger collapse control", () => {
  it("is hidden when no other account exists", () => {
    expect(otherAccountsLabel(0, false)).toBeNull();
  });

  it("counts the other accounts", () => {
    expect(otherAccountsLabel(1, false)).toBe("Show the other 1 account");
    expect(otherAccountsLabel(5, true)).toBe("Hide the other 5 accounts");
  });

  it("says how many payments are still in flight", () => {
    expect(inFlightText(1)).toBe("1 payment still in flight");
    expect(inFlightText(3)).toBe("3 payments still in flight");
  });
});

describe("payment ledger rows", () => {
  const row = (account: bigint, role: "payer" | "holds" | "payee", touched = false) => ({ account, role, touched, balance: 5n, change: 1n });
  const words = { payer: "payer", holds: "holds", payee: "payee" };

  it("lists an account that is both payer and payee once, with both roles", () => {
    const merged = mergeByAccount([row(16n, "payer"), row(2n, "holds", true), row(16n, "payee", true)]);
    expect(merged.map((r) => r.account)).toEqual([16n, 2n]);
    expect(merged[0]?.roles).toEqual(["payer", "payee"]);
    expect(merged[0]?.touched).toBe(true);
    expect(rolesText(merged[0]?.roles ?? [], words)).toBe("payer and payee");
  });

  it("keeps one row per role when every account is distinct", () => {
    const merged = mergeByAccount([row(1n, "payer"), row(2n, "holds"), row(3n, "payee")]);
    expect(merged.map((r) => r.roles)).toEqual([["payer"], ["holds"], ["payee"]]);
    expect(rolesText(["holds"], words)).toBe("holds");
  });
});

describe("overview window outline", () => {
  it("spans the window's events and stays inside the overview", () => {
    expect(bracketX({ from: 1, to: 50 }, 100, 400)).toEqual([0, 200]);
    expect(bracketX({ from: 51, to: 100 }, 100, 400)).toEqual([200, 400]);
    const [a, b] = bracketX({ from: 10, to: 10 }, 100, 400);
    expect(b - a).toBeGreaterThanOrEqual(2);
  });
});

describe("withMinus", () => {
  it("writes a negative amount with the minus sign and leaves others as they are", () => {
    expect(withMinus("-4,925.91")).toBe("−4,925.91");
    expect(withMinus("+4,925.91")).toBe("+4,925.91");
    expect(withMinus("0.00")).toBe("0.00");
  });
});

describe("conservationNote", () => {
  it("says both lines must be zero once every payment is terminal, and which is not", () => {
    expect(conservationNote(5n, -5n, 2)).toBe("Both lines above must be zero once every payment is terminal (I7).");
    expect(conservationNote(0n, 0n, 0)).toBe("Every payment is terminal, and both lines above are zero (I7).");
    expect(conservationNote(5n, 0n, 0)).toBe("Every payment is terminal, so both lines above must be zero (I7). Customer + holds − initial is not.");
    expect(conservationNote(0n, 5n, 0)).toBe("Every payment is terminal, so both lines above must be zero (I7). Payables + receivables is not.");
    expect(conservationNote(5n, -5n, 0)).toBe("Every payment is terminal, so both lines above must be zero (I7). Neither line is.");
  });

  it("after a violation of another invariant, states the imbalance and that the run stopped before I7 was checked", () => {
    const note = conservationNote(10_531_223n, 0n, 1, 3);
    expect(note).toBe("Customer + holds − initial is off by +105,312.23\u00a0INR. The run stopped at I3 atomicity, the violated invariant, so I7 was not checked.");
    expect(note).not.toMatch(/must be zero/);
    expect(conservationNote(5n, -5n, 0, 3)).toContain("Payables + receivables is off by");
    expect(conservationNote(0n, 0n, 0, 5)).toBe("Both lines above are zero. The run stopped at I5 stable outcomes, the violated invariant, so I7 was not checked.");
    // I7 itself was checked: the note says what it asks.
    expect(conservationNote(5n, 0n, 0, 7)).toContain("must be zero (I7)");
  });
});

describe("customersFirst", () => {
  it("puts the payer and the payee first, keeping the money's order otherwise", () => {
    const rows = [["payer"], ["holds"], ["payable"], ["receivable"], ["payee"]].map((roles, i) => ({ i, roles }));
    expect(customersFirst(rows).map((r) => r.roles.join())).toEqual(["payer", "payee", "holds", "payable", "receivable"]);
    expect(customersFirst([{ roles: ["holds"] }, { roles: ["payer", "payee"] }]).map((r) => r.roles.join())).toEqual(["payer,payee", "holds"]);
  });
});

describe("weighbridge", () => {
  it("tips with the drift, toward the customer money's pan when money was created, at most a full tip", () => {
    expect(beamTilt(0)).toBe(0);
    expect(beamTilt(1)).toBe(12);
    expect(beamTilt(-0.5)).toBe(-6);
    expect(beamTilt(3)).toBe(12);
  });

  it("reads level while money is conserved, and names the amount created or destroyed when it is not", () => {
    expect(weighbridgeText(0n, "balanced")).toBe("Level: money conserved");
    expect(weighbridgeText(-500_00n, "in-flight")).toBe("Level: −500.00\u00a0INR in flight, not an imbalance");
    expect(weighbridgeText(500_00n, "unbalanced")).toBe("Tipped: +500.00\u00a0INR created");
    expect(weighbridgeText(-500_00n, "unbalanced")).toBe("Tipped: −500.00\u00a0INR destroyed");
    expect(weighbridgeText(0n, "unbalanced")).toBe("Tipped: the ledgers do not balance");
  });

  it("reads the amount alone in the freeze-frame card, so nothing is cut", () => {
    expect(weighbridgeShortText(10_531_223n, "unbalanced")).toBe("Tipped: +105,312.23\u00a0INR");
    expect(weighbridgeShortText(0n, "balanced")).toBe("Level: money conserved");
  });
});

describe("manifests", () => {
  const bank1 = NodeID.FirstBank;
  const bank2 = NodeID.FirstBank + 1;
  const row = (bank: number, n: bigint, roles: ("payer" | "holds" | "payable" | "receivable" | "payee")[]) => ({ account: newAccountID(bank, n), roles });

  it("gives each bank its manifest, the payer's first, each with its customer's account first", () => {
    const m = manifests([row(bank1, 16n, ["payer"]), row(bank1, 1n, ["holds"]), row(bank1, 2n, ["payable"]), row(bank2, 3n, ["receivable"]), row(bank2, 17n, ["payee"])]);
    expect(m.map((x) => [x.name, x.side])).toEqual([
      ["bank1", "debit side"],
      ["bank2", "credit side"],
    ]);
    expect(m[1]?.rows.map((r) => r.roles.join())).toEqual(["payee", "receivable"]);
  });

  it("keeps a payment within one bank on one manifest, on both sides", () => {
    const m = manifests([row(bank1, 16n, ["payer", "payee"]), row(bank1, 1n, ["holds"]), row(bank1, 3n, ["receivable"])]);
    expect(m).toHaveLength(1);
    expect(m[0]?.side).toBe("debit and credit sides");
  });
});
