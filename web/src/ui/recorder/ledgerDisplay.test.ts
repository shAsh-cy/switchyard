import { describe, expect, it } from "vitest";
import { deltaColor, inFlightText, mergeByAccount, meterFraction, otherAccountsLabel, rolesText } from "./ledgerDisplay.ts";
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

describe("balance change colour", () => {
  it("colours money in and out while the books balance", () => {
    expect(deltaColor(5n, false)).toBe("var(--ok)");
    expect(deltaColor(-5n, false)).toBe("var(--violation)");
    expect(deltaColor(0n, false)).toBeUndefined();
  });

  it("keeps every change neutral once conservation is broken, so created money never reads as good", () => {
    expect(deltaColor(10_531_223n, true)).toBeUndefined();
    expect(deltaColor(-5n, true)).toBeUndefined();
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
