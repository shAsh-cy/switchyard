import { describe, expect, it } from "vitest";
import { formatAmountsIn, formatPaise } from "./units.ts";

describe("formatAmountsIn", () => {
  it("groups the amounts of a sentence the way formatPaise does", () => {
    expect(formatAmountsIn("Credit applied after the debit was voided: 105312.23 INR created (I3)")).toBe(
      "Credit applied after the debit was voided: 105,312.23 INR created (I3)",
    );
    expect(formatAmountsIn("from 1234567.05 INR to -2500.00 INR")).toBe(`from ${formatPaise(123456705n)} INR to -2,500.00 INR`);
  });

  it("leaves other numbers and sentences without amounts alone", () => {
    expect(formatAmountsIn("seed 673, 273 events, 2.95 s")).toBe("seed 673, 273 events, 2.95 s");
    expect(formatAmountsIn("12.50 INR")).toBe("12.50 INR");
  });
});
