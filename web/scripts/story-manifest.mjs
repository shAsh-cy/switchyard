// Writes web/src/fixtures/stories.json to stdout from the `switchyard-sim
// run --json` summaries of the recorded stories. Used by
// scripts/record-fixtures.sh. Arguments: one ID=TXN=SUMMARY_FILE per story.
// 64-bit values are decimal strings, because JSON numbers cannot hold them.
import { readFileSync } from "node:fs";

const stories = process.argv.slice(2).map((arg) => {
  const [id, txn, file] = arg.split("=");
  const run = JSON.parse(readFileSync(file, "utf8"));
  const v = run.violation;
  return {
    id,
    file: `${id}.bin`,
    seed: String(run.seed),
    profile: run.profile,
    mutations: run.mutations === "" ? [] : run.mutations.split(","),
    focusTxn: txn,
    workload: run.workload,
    events: run.events,
    stateHash: run.stateHash,
    traceSha256: run.traceSha256,
    violation:
      v === null
        ? null
        : { invariant: v.invariant, invariantId: v.invariantId, detail: v.detail, txn: String(v.txn), seq: v.seq },
  };
});

const manifest = {
  comment: "Written by scripts/record-fixtures.sh from switchyard-sim run --json. Do not edit.",
  stories,
};
process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
