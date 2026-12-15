import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { STORIES, storyUrl } from "../../fixtures/catalog.ts";
import { InvariantID, MsgKind, Step, SwitchState } from "../../gen/constants.ts";
import { RateHistory } from "../session/huntSession.ts";
import type { HuntLane } from "../sim/engine.ts";
import { parseGoDiff, tokenizeGo } from "./goDiff.ts";
import { Cell, finders, foundCellSeeds, huntGrid, idleLanes, laneNext, laneSeeds, seedsPerCell } from "./huntGrid.ts";
import { describeWorkload, huntWorkload } from "./huntWorkload.ts";
import { invariantCards } from "./invariantCards.ts";
import { actorOf, diffFiles, equivalentAdr, equivalentText, firedCounts, formatMs, matches, mutationNotes, neverFired, reasonParts, tableInvariants, undetectedReason } from "./mutationFacets.ts";
import { mutationTable, type MutationRow } from "./mutationTable.ts";
import { PARTICIPANTS, ROLES, happyPath, isNote, statusPush } from "./sequence.ts";
import { diagramEdges } from "./stateDiagram.ts";
import { transitionKey, transitionStories } from "./transitionStories.ts";

const lane = (explored: number, foundIndex: number | null = null): HuntLane => ({
  first: 1n,
  step: 4n,
  explored,
  found: foundIndex === null ? null : 1n + 4n * BigInt(foundIndex),
  foundIndex,
  done: false,
});

describe("huntGrid", () => {
  it("draws one cell per seed until a worker outgrows its row, then doubles", () => {
    expect(seedsPerCell([lane(10)], 10)).toBe(1);
    expect(seedsPerCell([lane(11)], 10)).toBe(2);
    expect(seedsPerCell([lane(10), lane(41)], 10)).toBe(8);
  });

  it("marks explored, fresh, and found cells, and keeps the cell count fixed", () => {
    const g = huntGrid([lane(6, 5), lane(2)], [lane(4), lane(2)], 8);
    expect(g.rows).toHaveLength(2);
    expect([...(g.rows[0]?.cells ?? [])]).toEqual([1, 1, 1, 1, 2, 3, 0, 0]);
    expect([...(g.rows[1]?.cells ?? [])]).toEqual([1, 1, 0, 0, 0, 0, 0, 0]);
    const big = huntGrid([lane(1_000_000)], undefined, 100);
    expect(big.rows[0]?.cells).toHaveLength(100);
    expect(big.seedsPerCell).toBe(16384);
    expect(big.rows[0]?.cells.filter((c) => c === Cell.Fresh).length).toBe(Math.ceil(1_000_000 / 16384));
  });

  it("wraps a worker's row onto more lines, one seed per cell, before cells hold more seeds", () => {
    expect(seedsPerCell([lane(30)], 10, 4)).toBe(1);
    expect(seedsPerCell([lane(41)], 10, 4)).toBe(2);
    const g = huntGrid([lane(23, 22), lane(5)], undefined, 10, 4);
    expect(g.lines).toBe(3);
    expect(g.seedsPerCell).toBe(1);
    expect(g.rows[0]?.cells).toHaveLength(30);
    // The violating seed is one cell: the 23rd seed, on the third line.
    expect([...(g.rows[0]?.cells ?? [])].indexOf(Cell.Found)).toBe(22);
    expect([...(g.rows[0]?.cells ?? [])].filter((c) => c === Cell.Found)).toHaveLength(1);
    expect(huntGrid([lane(0)], undefined, 10, 4).lines).toBe(1);
    const full = huntGrid([lane(100)], undefined, 10, 4);
    expect(full.lines).toBe(3);
    expect(full.seedsPerCell).toBe(4);
  });

  it("names the seeds a many-seed violating cell stands for", () => {
    // Worker seeds 1, 5, 9, ...; the violating seed is index 6 (seed 25); cells of 4 seeds.
    expect(foundCellSeeds(lane(8, 6), 4)).toEqual({ first: 17n, last: 29n });
    expect(foundCellSeeds(lane(8, 6), 1)).toBeNull();
    expect(foundCellSeeds(lane(8), 4)).toBeNull();
  });

  it("labels a worker's seeds and its next seed", () => {
    expect(laneSeeds(lane(3))).toBe("1, 5, 9, ...");
    expect(laneNext(lane(3))).toBe(13n);
    expect(laneSeeds({ ...lane(3), first: null })).toBe("bundled seeds");
  });

  it("names the worker that found the reported seed and the others that hit one", () => {
    const lanes = [lane(9), { ...lane(9), found: 30n }, { ...lane(9), found: 14n }];
    expect(finders(lanes, 14n)).toEqual({ worker: 3, others: [{ worker: 2, seed: 30n }] });
    expect(finders(lanes, 7n)).toEqual({ worker: null, others: [{ worker: 2, seed: 30n }, { worker: 3, seed: 14n }] });
    expect(finders(undefined, 7n)).toEqual({ worker: null, others: [] });
  });

  it("starts worker i at seed i + 1 with a stride of the worker count", () => {
    expect(idleLanes(3).map((l) => [l.first, l.step, l.explored])).toEqual([[1n, 3n, 0], [2n, 3n, 0], [3n, 3n, 0]]);
  });
});

describe("RateHistory", () => {
  it("samples seeds per second over intervals and keeps a bounded window", () => {
    const h = new RateHistory();
    expect(h.add({ seedsExplored: 1, seedsPerSecond: 0, workers: 1, elapsedMs: 50 })).toBeNull();
    expect(h.add({ seedsExplored: 10, seedsPerSecond: 0, workers: 1, elapsedMs: 500 })).toEqual([20]);
    expect(h.add({ seedsExplored: 40, seedsPerSecond: 0, workers: 1, elapsedMs: 1000 })).toEqual([20, 60]);
    for (let i = 0; i < 200; i++) h.add({ seedsExplored: 40 + i, seedsPerSecond: 0, workers: 1, elapsedMs: 1000 + (i + 1) * 1000 });
    expect(h.add({ seedsExplored: 1000, seedsPerSecond: 0, workers: 1, elapsedMs: 1_000_000 })?.length).toBe(60);
  });
});

describe("goDiff", () => {
  it("tokenizes Go keywords, strings, comments, numbers, and calls", () => {
    const spans = tokenizeGo(`if err := b.save(m, 42); err != nil { return "x" } // done`);
    const of = (t: string) => spans.filter((s) => s.token === t).map((s) => s.text);
    expect(of("keyword")).toEqual(["if", "nil", "return"]);
    expect(of("func")).toEqual(["save"]);
    expect(of("number")).toEqual(["42"]);
    expect(of("string")).toEqual([`"x"`]);
    expect(of("comment")).toEqual(["// done"]);
    expect(of("ident")).toEqual(["err", "b", "m", "err"]);
    expect(of("punct")).toEqual([":=", ".", "(", ",", ");", "!=", "{", "}"]);
    expect(spans.map((s) => s.text).join("")).toBe(`if err := b.save(m, 42); err != nil { return "x" } // done`);
  });

  it("finds types in a signature: pointers, qualified names, parameters, and results", () => {
    const spans = tokenizeGo("func (b *Bank) open(m *core.Message, id core.TxnID, d decider, n int) error {");
    const of = (t: string) => spans.filter((s) => s.token === t).map((s) => s.text);
    expect(of("type")).toEqual(["Bank", "Message", "TxnID", "decider", "int", "error"]);
    expect(of("func")).toEqual(["open"]);
    expect(of("ident")).toEqual(["b", "m", "core", "id", "core", "d", "n"]);
    // A product is not a pointer type.
    expect(tokenizeGo("x := a*b").filter((s) => s.token === "type")).toEqual([]);
  });

  it("colours the signature in a hunk header", () => {
    const [hunk] = parseGoDiff("@@ x.go:9 func (s *Switch) retry(t *txn) @@\n");
    expect(hunk?.spans.filter((s) => s.token === "type").map((s) => s.text)).toEqual(["Switch", "txn"]);
    expect(hunk?.spans.map((s) => s.text).join("")).toBe("@@ x.go:9 func (s *Switch) retry(t *txn) @@");
  });

  it("classifies diff lines", () => {
    const lines = parseGoDiff("--- a/x.go\n+++ b/x.go (M01)\n@@ x.go:1 @@\n \tkeep()\n-\told()\n+\tnew()\n");
    expect(lines.map((l) => l.kind)).toEqual(["file", "file", "hunk", "context", "del", "add"]);
    expect(lines[5]?.spans.map((s) => s.text).join("")).toBe("    new()");
  });
});

describe("mutationFacets", () => {
  const row = (over: Partial<MutationRow>): MutationRow => ({
    id: "M99",
    title: "t",
    description: "d",
    expected: ["I2"],
    diff: "+++ b/internal/core/switching/switch.go (M99)\n",
    detected: 0,
    searches: 20,
    median_seeds: null,
    median_ms: null,
    fired: {},
    example_seed: null,
    ...over,
  });

  it("formats times without ever showing 0 ms", () => {
    expect(formatMs(0)).toBe("under 1 ms");
    expect(formatMs(85)).toBe("85 ms");
    expect(formatMs(12_345)).toBe("12.3 s");
    expect(formatMs(null)).toBe("none detected");
  });

  it("finds the actor from the diff's file", () => {
    expect(diffFiles(row({}).diff)).toEqual(["internal/core/switching/switch.go"]);
    expect(actorOf(row({}))).toBe("switch");
    expect(actorOf(row({ diff: "+++ b/internal/core/bank/x.go\n" }))).toBe("bank");
    expect(actorOf(row({ diff: "+++ b/internal/core/psp/psp.go\n" }))).toBe("psp");
    expect(actorOf(row({ diff: "+++ b/internal/sim/wal.go\n" }))).toBe("simulator storage");
    expect(actorOf(row({ diff: "+++ b/internal/groupcommit/groupcommit.go\n" }))).toBe("group commit");
    expect(actorOf(row({ diff: "" }))).toBe("other");
  });

  it("orders fired invariants numerically and marks the expected ones", () => {
    expect(firedCounts(row({ fired: { I10: 1, I2: 3, I3: 0 } }))).toEqual([
      { code: "I2", count: 3, expected: true },
      { code: "I10", count: 1, expected: false },
    ]);
    expect(tableInvariants({ ...mutationTable, mutations: [row({ fired: { I10: 1 } })] })).toEqual(["I2", "I10"]);
  });

  it("lists the expected invariants that never fired in a detected mutation", () => {
    expect(neverFired(row({ detected: 20, fired: { I8: 20 } }))).toEqual(["I2"]);
    expect(neverFired(row({ detected: 20, expected: ["I9", "I8"], fired: { I3: 17, I8: 2 } }))).toEqual(["I9"]);
    expect(neverFired(row({ detected: 20, fired: { I2: 18, I11: 2 } }))).toEqual([]);
    // An undetected mutation says so with its own chip.
    expect(neverFired(row({ detected: 0 }))).toEqual([]);
  });

  it("filters by actor and by expected or fired invariant", () => {
    const r = row({ fired: { I8: 2 } });
    expect(matches(r, { actor: "switch", invariant: null })).toBe(true);
    expect(matches(r, { actor: "bank", invariant: null })).toBe(false);
    expect(matches(r, { actor: null, invariant: "I2" })).toBe(true);
    expect(matches(r, { actor: null, invariant: "I8" })).toBe(true);
    expect(matches(r, { actor: null, invariant: "I9" })).toBe(false);
  });

  it("explains an undetected mutation from its notes, or from its numbers", () => {
    const t = { ...mutationTable, max_seeds: 1000 };
    expect(undetectedReason(t, { ...row({}), notes: " Redundant with the state table. " } as MutationRow)).toBe("Redundant with the state table.");
    expect(undetectedReason(t, row({}))).toBe("No invariant fired in 20 searches of up to 1,000 seeds each; I2 was expected to.");
    expect(mutationNotes(row({}))).toBeNull();
    expect(mutationNotes({ ...row({}), notes: "  " } as MutationRow)).toBeNull();
    // The generated table records M01's decision (ADR 0017).
    const m01 = mutationTable.mutations.find((m) => m.id === "M01");
    if (m01 === undefined) throw new Error("no M01");
    expect(reasonParts(mutationNotes(m01) ?? "").some((p) => p.adr === "0017")).toBe(true);
  });

  it("splits out decision record references so the view can link them", () => {
    expect(reasonParts("Kept, see ADR 0017. I11 checks it.")).toEqual([{ text: "Kept, see " }, { text: "ADR 0017", adr: "0017" }, { text: ". I11 checks it." }]);
    expect(reasonParts("No record.")).toEqual([{ text: "No record." }]);
  });
});

describe("invariantCards", () => {
  it("has one card per invariant naming the mutations that fired it", () => {
    const cards = invariantCards(mutationTable);
    expect(cards.map((c) => c.id)).toEqual(Object.values(InvariantID).filter((v) => v !== 0));
    for (const m of mutationTable.mutations) {
      for (const [code, n] of Object.entries(m.fired)) {
        expect(cards.find((c) => c.code === code)?.hits.find((h) => h.id === m.id)?.count).toBe(n);
      }
      for (const code of m.expected) expect(cards.find((c) => c.code === code)?.hits.some((h) => h.id === m.id)).toBe(true);
    }
  });

  it("splits the mutations that made it fire from those expected to that it never caught first", () => {
    for (const c of invariantCards(mutationTable)) {
      expect(c.violatedBy.every((h) => h.count > 0)).toBe(true);
      expect(c.notCaught.every((h) => h.count === 0 && h.expected)).toBe(true);
      expect(c.violatedBy.length + c.notCaught.length).toBe(c.hits.length);
    }
    const i11 = invariantCards(mutationTable).find((c) => c.code === "I11");
    expect(i11?.notCaught.map((h) => h.id)).toContain("M01");
    expect(i11?.violatedBy.map((h) => h.id)).not.toContain("M01");
  });

  it("names an equivalent mutation and its decision record from the table's notes", () => {
    const m01 = mutationTable.mutations.find((m) => m.id === "M01");
    if (m01 === undefined) throw new Error("no M01");
    expect(equivalentAdr(m01)).toBe("0017");
    expect(equivalentText("0017")).toBe("Equivalent mutation (ADR 0017): it changes no message or posting, so no invariant can detect it");
    for (const m of mutationTable.mutations.filter((r) => r.id !== "M01")) expect(equivalentAdr(m), m.id).toBeNull();
  });

  it("marks a mutation that no measured search detected, from the table alone", () => {
    const base = mutationTable.mutations[0];
    if (base === undefined) throw new Error("empty table");
    const missed = { ...base, id: "M90", expected: ["I4"], detected: 0, median_ms: null, median_seeds: null, fired: {} };
    const caughtElsewhere = { ...base, id: "M91", expected: ["I4"], detected: 20, median_ms: 3, median_seeds: 2, fired: { I1: 20 } };
    const hits = (t: typeof mutationTable) => invariantCards(t).find((c) => c.code === "I4")?.hits ?? [];
    const measuredHits = hits({ ...mutationTable, measured: true, mutations: [missed, caughtElsewhere] });
    expect(measuredHits.map((h) => [h.id, h.undetected])).toEqual([["M90", true], ["M91", false]]);
    // Before the table is measured nothing is known to be undetected.
    expect(hits({ ...mutationTable, measured: false, mutations: [missed] }).map((h) => h.undetected)).toEqual([false]);
    // In the generated table, every mutation with no detection is marked wherever it is listed.
    for (const c of invariantCards(mutationTable)) {
      for (const h of c.hits) expect(h.undetected).toBe(mutationTable.measured && mutationTable.mutations.find((m) => m.id === h.id)?.detected === 0);
    }
  });
});

describe("sequence", () => {
  it("draws the happy path from the generated names", () => {
    const items = happyPath(null);
    expect(items.filter(isNote).map((n) => n.label)).toEqual(["COMPLETED"]);
    expect(items.some((i) => !isNote(i) && i.label === "DebitReserve")).toBe(true);
    expect(items.some((i) => !isNote(i) && i.hint === true)).toBe(false);
  });

  it("names the banks and the replies as the recorder does", () => {
    const items = happyPath({ label: "StatusReply" });
    const labels = items.filter((i) => !isNote(i)).map((i) => i.label);
    expect(labels).toEqual(expect.arrayContaining([
      "StatusReply PENDING", "ReserveReply RESERVED", "CreditReply CREDITED", "CommitReply COMMITTED",
      "StatusReply COMPLETED", "StatusReply COMPLETED", "ClientReply COMPLETED",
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

  it("adds the terminal status push once the constants name one", () => {
    const before = Object.fromEntries(Object.entries(Step).filter(([k]) => k !== "StepNotify"));
    expect(statusPush(before, { ...MsgKind })).toBeNull();
    expect(statusPush({ ...before, StepPush: 8 }, { ...MsgKind })).toEqual({ label: "StatusReply" });
    // The generated constants name it StepNotify (ADR 0016).
    expect(statusPush()).toEqual({ label: "StatusReply" });
    const items = happyPath({ label: "StatusReply" });
    const push = items.findIndex((i) => !isNote(i) && i.hint === true);
    const done = items.findIndex((i) => isNote(i));
    expect(push).toBe(done + 1);
    // Polling stays.
    expect(items.slice(push + 1).some((i) => !isNote(i) && i.label === "Status")).toBe(true);
  });
});

describe("transitionStories", () => {
  it("finds a bundled story for the transitions the stories take", async () => {
    const found = await transitionStories(STORIES, async (s) => new Uint8Array(await readFile(fileURLToPath(storyUrl(s)))).buffer);
    const happy = found.get(transitionKey(SwitchState.SwitchInitiated, SwitchState.SwitchDebitReserved));
    expect(happy).toBeDefined();
    expect(happy?.from).toBeLessThan(happy?.seq ?? 0);
    expect(happy?.from).toBeGreaterThan(0);
    // The diagram draws the transitions of PROTOCOL.md section 4; most have a story.
    const covered = diagramEdges.filter((e) => found.has(transitionKey(e.from, e.to))).length;
    expect(covered).toBeGreaterThan(diagramEdges.length / 2);
    // A transition that a clean story takes is shown with a clean story, never with a run that has a bug injected.
    const clean = STORIES.filter((s) => s.mutations.length === 0);
    const cleanFound = await transitionStories(clean, async (s) => new Uint8Array(await readFile(fileURLToPath(storyUrl(s)))).buffer);
    for (const [key, t] of found) {
      if (cleanFound.has(key)) expect(t.story.mutations, key).toEqual([]);
    }
  });
});

describe("hunt workload", () => {
  it("uses the workload of the bundled story of the mutation and profile, else the default", () => {
    const bug = STORIES.find((s) => s.id === "bug");
    if (bug === undefined) throw new Error("no bug story");
    const mutation = bug.mutations[0] ?? "";
    expect(huntWorkload(STORIES, mutation, bug.profile)).toEqual({ workload: bug.workload, story: bug });
    expect(huntWorkload(STORIES, mutation, bug.profile === "calm" ? "swarm" : "calm")).toBeNull();
    expect(huntWorkload(STORIES, "M99", bug.profile)).toBeNull();
  });

  it("describes a workload in words", () => {
    expect(describeWorkload({ payments: 5, accounts: 1, banks: 2, faultPhaseMs: 2000 })).toBe("up to 5 payment requests, 1 account per bank, 2 banks, faults for 2\u00a0s");
    expect(describeWorkload({ payments: 1, accounts: 4, banks: 3, faultPhaseMs: 1500 })).toBe("up to 1 payment request, 4 accounts per bank, 3 banks, faults for 1500\u00a0ms");
  });
});
