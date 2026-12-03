// Picks the transaction a curated story is about, from the JSON output of
// `switchyard-sim replay --json` on stdin. Prints the transaction id, or
// nothing when the run has no suitable transaction.
// Used by scripts/record-fixtures.sh. Usage: node select-story.mjs clean|timeout
import { readFileSync } from "node:fs";

const kind = process.argv[2];
const run = JSON.parse(readFileSync(0, "utf8"));
const byTxn = new Map();
for (const e of run.events) {
  if (e.txn === 0) continue;
  let list = byTxn.get(e.txn);
  if (list === undefined) byTxn.set(e.txn, (list = []));
  list.push(e);
}

const has = (events, text) => events.some((e) => e.text.includes(text));

// A payment between two different banks that completes without a dropped,
// duplicated, delayed, or reordered message.
function clean(txn, events) {
  const pay = events.find((e) => e.kind === "Send" && e.text.includes(`Send Pay to switch, txn ${txn},`));
  const banks = pay?.text.match(/(bank\d+)\/\d+ -> (bank\d+)\/\d+$/);
  return (
    banks !== null && banks !== undefined && banks[1] !== banks[2] &&
    has(events, `switch Transition txn ${txn} CREDIT_POSTED -> COMPLETED`) &&
    has(events, `psp Transition txn ${txn} PSP_SUBMITTED -> PSP_COMPLETED`) &&
    !events.some((e) => e.kind === "Drop" || /\[(duplicate|delayed|reordered)/.test(e.text))
  );
}

// A payment whose Credit is lost, so that the switch's credit deadline fires
// (CREDIT_UNCERTAIN), the credit is cancelled, the debit is voided, and the
// PSP reports REVERSED.
function timeout(txn, events) {
  return (
    events.some((e) => e.kind === "Drop" && e.text.includes(`Drop Credit from switch, txn ${txn}`)) &&
    has(events, `switch Transition txn ${txn} DEBIT_RESERVED -> CREDIT_UNCERTAIN`) &&
    has(events, `switch Transition txn ${txn} CREDIT_UNCERTAIN -> REVERSAL_PENDING`) &&
    has(events, `switch Transition txn ${txn} REVERSAL_PENDING -> REVERSED`) &&
    events.some((e) => e.text.includes(`psp Transition txn ${txn} `) && e.text.endsWith("-> PSP_REVERSED"))
  );
}

const tests = { clean, timeout };
const test = tests[kind];
if (test === undefined) {
  console.error(`select-story: unknown story kind ${kind}`);
  process.exit(2);
}
for (const [txn, events] of [...byTxn].sort((a, b) => a[0] - b[0])) {
  if (test(txn, events)) {
    console.log(txn);
    break;
  }
}
