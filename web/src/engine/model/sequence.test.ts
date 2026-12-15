import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { STORIES, storyUrl } from "../../fixtures/catalog.ts";
import { PaymentModel } from "../payment/model.ts";
import { CheckpointIndex } from "../state/checkpoints.ts";
import { TraceIndex } from "../state/traceIndex.ts";
import { TimelineModel } from "../timeline/model.ts";
import { BinaryTraceDecoder } from "../trace/decoder.ts";
import { PARTICIPANTS, ROLES, happyPath, isNote, paymentSequence } from "./sequence.ts";

async function cleanStory(): Promise<SequenceOf> {
  const story = STORIES.find((s) => s.id === "clean");
  if (story === undefined) throw new Error("no clean story");
  const d = new BinaryTraceDecoder(new Uint8Array(await readFile(fileURLToPath(storyUrl(story)))).buffer);
  const model = new PaymentModel({ decoder: d, index: new TraceIndex(d), model: new TimelineModel(d), checkpoints: new CheckpointIndex(d) }, story.focusTxn);
  return { model, d };
}
interface SequenceOf {
  readonly model: PaymentModel;
  readonly d: BinaryTraceDecoder;
}

const labels = () => happyPath().map((i) => i.label);

describe("sequence", () => {
  it("follows the order of the bundled clean story's trace", async () => {
    const { model, d } = await cleanStory();
    expect(happyPath()).toEqual(paymentSequence(model, d));
  });

  it("reports COMPLETED at CREDIT_POSTED, before the debit's commit, and answers the client then (ADR 0024)", () => {
    const l = labels();
    const posted = l.indexOf("CREDIT_POSTED");
    const push = happyPath().findIndex((i) => !isNote(i) && i.hint === true);
    expect(posted).toBeGreaterThan(l.indexOf("CreditReply CREDITED"));
    expect(push).toBe(posted + 1);
    expect(push).toBeLessThan(l.indexOf("DebitCommit"));
    expect(push).toBeLessThan(l.indexOf("ClientReply COMPLETED"));
    expect(l.at(-1)).toBe("COMPLETED");
    expect(happyPath().filter(isNote).map((n) => n.label)).toEqual(["CREDIT_POSTED", "COMPLETED"]);
  });

  it("names the banks and the replies as the recorder does", () => {
    const items = happyPath();
    expect(labels()).toEqual(expect.arrayContaining([
      "StatusReply PENDING", "ReserveReply RESERVED", "CreditReply CREDITED", "CommitReply COMMITTED",
      "StatusReply COMPLETED", "ClientReply COMPLETED",
    ]));
    expect(PARTICIPANTS).toEqual(["client", "psp", "switch", "bank1", "bank2"]);
    expect([ROLES.psp, ROLES.bank1, ROLES.bank2]).toEqual(["payer PSP", "payer bank", "payee bank"]);
    // The reserve and commit go to the payer bank, the credit to the payee bank.
    const to = (label: string) => items.find((i) => !isNote(i) && i.label === label);
    expect(to("DebitReserve")).toMatchObject({ to: "bank1" });
    expect(to("Credit")).toMatchObject({ to: "bank2" });
    expect(to("DebitCommit")).toMatchObject({ to: "bank1" });
    expect(JSON.stringify(items)).not.toMatch(/remitter|beneficiary/);
  });
});
