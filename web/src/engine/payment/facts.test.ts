import { describe, expect, it } from "vitest";
import { NodeID } from "../../gen/constants.ts";
import { paymentStations, type PaymentFacts } from "./facts.ts";

const BANK1 = NodeID.FirstBank;
const BANK2 = NodeID.FirstBank + 1;
const facts = (remitter: number, beneficiary: number): PaymentFacts => ({ txn: 1n, pay: 2, amount: 500n, payer: 1n, payee: 2n, remitter, beneficiary });
const roles = (f: PaymentFacts | null, banks: number) => paymentStations(f, banks).map((s) => [s.node, s.role]);

describe("paymentStations", () => {
  it("lists the client, the PSP, the switch, then the payment's banks in bank order with their roles", () => {
    const head = [
      [NodeID.NodeClient, ""],
      [NodeID.NodePSP, "payer PSP"],
      [NodeID.NodeSwitch, ""],
    ];
    expect(roles(facts(BANK2, BANK1), 2)).toEqual([...head, [BANK1, "payee bank"], [BANK2, "payer bank"]]);
    expect(roles(facts(BANK1, BANK1), 2)).toEqual([...head, [BANK1, "payer and payee bank"]]);
    expect(roles(null, 3)).toEqual([...head, [BANK1, "bank"], [BANK2, "bank"], [BANK1 + 2, "bank"]]);
  });
});
