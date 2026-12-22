import { describe, expect, it } from "vitest";
import { NodeID, TimerKind } from "../../gen/constants.ts";
import type { PaymentLedgerRow } from "../payment/ledger.ts";
import type { DeadlineAt } from "../payment/types.ts";
import { MANIFEST_ROWS, PLATE_PAD, layoutYard, type YardSpec } from "./geometry.ts";
import { CHIP_PAD, hiddenChip, hiddenText, inkOf, manifestOf, notePlate, settle, sharedNote, type CarItem, type SignalItem, type TextItem } from "./scene.ts";
import { YARD_SIZES } from "./sizes.ts";

const BANK1 = NodeID.FirstBank;
const BANK2 = NodeID.FirstBank + 1;

/** A payment within one bank, bank1 paying bank1: the stations a one-bank run's yard lays out. */
function oneBank(width: number): YardSpec {
  return {
    banks: [BANK1],
    plates: [
      { node: NodeID.NodeClient, name: "client", role: "", signals: 0 },
      { node: NodeID.NodePSP, name: "psp", role: "payer PSP", signals: 1 },
      { node: NodeID.NodeSwitch, name: "switch", role: "", signals: 0 },
      { node: BANK1, name: "bank1", role: "payer and payee bank", signals: 2 },
    ],
    width,
  };
}

const MS = 1_000_000;

function deadline(timer: number, leftNs: number, how: { fired?: boolean; stale?: boolean } = {}): DeadlineAt {
  const name = timer === TimerKind.TimerReserveDeadline ? "reserve deadline" : "credit deadline";
  const stale = how.stale === true;
  return {
    deadline: { seq: 90, armed: 10, node: NodeID.NodeSwitch, timer, name, dueNs: 5_000 * MS + leftNs, link: 2, stale, staleFrom: stale ? 20 : 0 },
    fired: how.fired === true,
    stale: stale && how.fired !== true,
  };
}

const NOW = 5_000 * MS;
const reserve = (left: number, how?: { fired?: boolean; stale?: boolean }) => deadline(TimerKind.TimerReserveDeadline, left, how);
const credit = (left: number, how?: { fired?: boolean; stale?: boolean }) => deadline(TimerKind.TimerCreditDeadline, left, how);

// The reserve and the credit deadline as a one-bank payment arms them over its one section from the switch: both
// live; the reserve stale once the debit is reserved; one firing; times in seconds and in milliseconds.
const PAIRS: readonly (readonly [string, DeadlineAt, DeadlineAt])[] = [
  ["both live", reserve(1_977 * MS), credit(1_500 * MS)],
  ["the reserve stale", reserve(1_977 * MS, { stale: true }), credit(1_500 * MS)],
  ["both stale", reserve(977.123 * MS, { stale: true }), credit(999.999 * MS, { stale: true })],
  ["the reserve firing stale", reserve(0, { fired: true, stale: true }), credit(12_345 * MS)],
  ["the credit firing", reserve(977.123 * MS, { stale: true }), credit(0, { fired: true })],
  ["times in milliseconds", reserve(977.123 * MS), credit(999.999 * MS)],
];

describe.each(YARD_SIZES)("a one-bank payment's deadline plate at $name px", (size) => {
  const g = layoutYard(oneBank(size.width));
  const note = g.links.find((l) => l.down === BANK1)?.note;
  if (note === undefined) throw new Error("no link to the bank");

  it.each(PAIRS)("shows both deadlines, a line each, with %s", (_, a, b) => {
    const p = notePlate(note, [a, b], null, NOW, g.type);
    expect(p.dropped).toBe(0);
    expect(p.lines).toHaveLength(2);
    expect(p.lines[0]).toMatch(/^reserve /);
    expect(p.lines[1]).toMatch(/^credit /);
    // Each line fits the plate, past its signal head where it has one.
    const inset = PLATE_PAD + (p.kind === "note" ? 20 : 0);
    for (const l of p.lines) expect(l.length * g.type.advance).toBeLessThanOrEqual(note.w - inset - PLATE_PAD);
    // A stale deadline says so where its line has room; a firing one says it fires.
    if (a.fired) expect(p.lines[0]).toContain("fires");
    if (b.fired) expect(p.lines[1]).toContain("fires");
  });

  it("keeps a desk's deadline lines whole beside the signal head", () => {
    if (size.width < 600) return;
    const p = notePlate(note, [reserve(1_977 * MS, { stale: true }), credit(1_500 * MS)], null, NOW, g.type);
    expect(p.kind).toBe("note");
    expect(p.lines).toEqual(["reserve 1.977 s, stale", "credit 1.500 s left"]);
  });

  it("writes one deadline alone on two lines, its name over its time", () => {
    const p = notePlate(note, [credit(1_500 * MS)], null, NOW, g.type);
    expect(p.dropped).toBe(0);
    expect(p.lines).toEqual(["credit deadline", "1.500 s left"]);
  });
});

describe("sharedNote", () => {
  it("shortens a deadline's line as far as the room needs, keeping its name", () => {
    const d = reserve(977.123 * MS, { stale: true });
    expect(sharedNote(d, NOW, 40)).toBe("reserve 977.123 ms left, stale");
    expect(sharedNote(d, NOW, 25)).toBe("reserve 977.123 ms, stale");
    expect(sharedNote(d, NOW, 23)).toBe("reserve 977.1 ms, stale");
    expect(sharedNote(d, NOW, 16)).toBe("reserve stale");
    expect(sharedNote(reserve(977.123 * MS), NOW, 16)).toBe("reserve 977.1 ms");
    expect(sharedNote(credit(0, { fired: true }), NOW, 20)).toBe("credit fires now");
    expect(sharedNote(credit(0, { fired: true, stale: true }), NOW, 14)).toBe("credit fires");
  });
});

function row(role: PaymentLedgerRow["role"], change: bigint): PaymentLedgerRow {
  return { account: 1n, label: role, role, balance: 0n, change, touched: false };
}

describe("a bank's manifest", () => {
  it("lists a payment within one bank on as many lines as its plate holds, the void in the holds' place", () => {
    const rows = [row("payer", 0n), row("holds", 0n), row("payable", 0n), row("receivable", 0n), row("payee", 0n)];
    const m = manifestOf({ remitter: BANK1, beneficiary: BANK1 }, rows, BANK1, 400_000n);
    expect(m.lines).toHaveLength(MANIFEST_ROWS);
    expect(m.lines[1]).toBe("hold voided 4,000.00");
    // Line indices count the plate's title as line 0.
    expect(m.voided).toBe(2);
    expect(m.marked).toContain(2);
  });

  it("adds the void as a line of its own at a payer bank with room for it", () => {
    const rows = [row("payer", 0n), row("holds", 0n), row("payable", 0n), row("receivable", 500n), row("payee", 500n)];
    const m = manifestOf({ remitter: BANK1, beneficiary: BANK2 }, rows, BANK1, 400_000n);
    expect(m.lines).toEqual(["payer      0.00", "holds      0.00", "payable    0.00", "hold voided 4,000.00"]);
    expect(m.voided).toBe(4);
    expect(manifestOf({ remitter: BANK1, beneficiary: BANK2 }, rows, BANK2, null).lines).toEqual(["receivable +5.00", "payee      +5.00"]);
  });
});

describe("the last pass over a frame's words", () => {
  const type = layoutYard(oneBank(892)).type;
  const text = (kind: TextItem["kind"], x: number, y: number, lines: string[], lift = false): TextItem => ({ kind, box: { x, y, w: 200, h: 100 }, lines, tone: "text", lift });
  const car = { id: 1, name: "Credit" } as unknown as CarItem["car"];
  const carAt = (x: number, y: number, lines: string[]): CarItem => ({ car, refused: false, phase: "running", box: { x, y, w: 143, h: 51 }, lines, dx: 1, dy: 0, offending: false });
  const signal = (x: number, y: number, name: string): SignalItem => ({ lift: false, box: { x, y, w: 136, h: 20 }, aspect: "caution", name });

  it("keeps every word where none overlaps another", () => {
    const w = { fixed: [], cars: [carAt(0, 0, ["Credit", "1,000.00 INR"])], signals: [signal(0, 100, "RESERVED")], texts: [text("manifest", 0, 200, ["bank1 manifest", "payer -1.00"])] };
    const s = settle(w, type);
    expect(s.hidden).toBe(0);
    expect(s.texts).toEqual(w.texts);
    expect(s.cars).toEqual(w.cars);
  });

  it("hides a manifest's lines from the first that meets a car's name, and those under it", () => {
    // A manifest written at the car's place: its title clears the car's first line, its second line meets it.
    const m = text("manifest", 0, -16, ["bank1 manifest", "payer -1.00", "holds +1.00"]);
    const s = settle({ fixed: [], cars: [carAt(0, 0, ["Credit"])], signals: [], texts: [m] }, type);
    expect(s.cars[0]?.lines).toEqual(["Credit"]);
    expect(s.texts[0]?.lines).toEqual(["bank1 manifest"]);
    expect(s.hidden).toBe(2);
  });

  it("gives a deadline's plate way to a tag, and a car's words to a signal's name, never the alarm or a station name", () => {
    const tag = text("tag", 0, 0, ["clamp on: tombstone"]);
    const note = text("note", -27, -4, ["credit deadline", "1.500 s left"]);
    const plate = text("plate", 300, 0, ["bank1", "payee bank"]);
    const alarm = text("alarm", 300 - PLATE_PAD - 20, -4, ["I4 broken"], true);
    const c = carAt(500, 0, ["Credit", "1,000.00 INR"]);
    // The signal's name stands where the car's second line is written.
    const sg = signal(500 + 3 - 20, 3 + type.line - (20 - type.line) / 2, "DEBIT_RESERVED");
    const s = settle({ fixed: [plate], cars: [c], signals: [sg], texts: [note, tag, alarm] }, type);
    expect(s.texts.map((t) => t.kind)).toEqual(["tag", "alarm"]);
    expect(s.signals[0]?.name).toBe("DEBIT_RESERVED");
    expect(s.cars[0]?.lines).toEqual(["Credit"]);
    expect(s.hidden).toBe(3);
  });

  it("lets the alarm's plate stand over what its veil dims, but not over what stands above the veil", () => {
    const alarm = text("alarm", 0, 0, ["I4 broken", "at bank1, event 9"], true);
    const dimmed = text("note", 0, -4, ["credit deadline"]);
    const lifted = text("weighbridge", 0, -4, ["conservation balanced"], true);
    expect(settle({ fixed: [], cars: [], signals: [], texts: [alarm, dimmed] }, type).hidden).toBe(0);
    const s = settle({ fixed: [], cars: [], signals: [], texts: [alarm, lifted] }, type);
    expect(s.texts.map((t) => t.kind)).toEqual(["alarm"]);
    expect(s.hidden).toBe(1);
  });
});

describe("the count of labels hidden", () => {
  it("says how many", () => {
    expect(hiddenText(1)).toBe("1 label hidden");
    expect(hiddenText(3)).toBe("3 labels hidden");
  });

  const SHORT = "balanced, drift +1,000.00 INR";
  const weighOf = (g: ReturnType<typeof layoutYard>): TextItem => ({ kind: "weighbridge", box: g.weighbridge, lines: ["conservation balanced, drift +1,000.00 INR"], tone: "text", lift: true });

  it.each(YARD_SIZES)("is a chip in the yard's bottom right corner, at the end of the weighbridge's row, at $name px", (size) => {
    const g = layoutYard(oneBank(size.width));
    const weigh = weighOf(g);
    const placed = hiddenChip(g, 12, { fixed: [], cars: [], signals: [], texts: [weigh] }, SHORT);
    if (placed === null) throw new Error("no chip");
    const { chip } = placed;
    expect(chip.kind).toBe("hidden");
    expect(inkOf(chip, g.type).w).toBeLessThanOrEqual(chip.box.w - 2 * CHIP_PAD);
    expect(chip.box.x + chip.box.w).toBeLessThanOrEqual(g.weighbridge.x + g.weighbridge.w - PLATE_PAD);
    expect(chip.box.y).toBeGreaterThanOrEqual(g.weighbridge.y);
    expect(chip.box.y + chip.box.h).toBeLessThanOrEqual(g.weighbridge.y + g.weighbridge.h);
    // From a tablet up the weighbridge keeps its whole line; a phone's gives up its lead word for the chip.
    const line = placed.weighbridge ?? weigh;
    expect(line.lines).toEqual(size.width >= 600 ? weigh.lines : [SHORT]);
    if (size.width >= 600) expect(chip.lines).toEqual(["12 labels hidden"]);
    const ink = inkOf(line, g.type);
    expect(chip.box.x).toBeGreaterThan(ink.x + ink.w);
  });

  it("takes a phone's top left corner where the weighbridge's short line leaves no room, and none where that is taken", () => {
    const g = layoutYard(oneBank(340));
    const weigh = weighOf(g);
    const long = "consequence: unbalanced, drift +105,312.23 INR";
    const wide = { ...weigh, lines: [long] };
    const corner = hiddenChip(g, 123, { fixed: [], cars: [], signals: [], texts: [wide] }, long)?.chip;
    expect(corner?.box.x).toBe(g.alarm.x);
    expect(corner?.box.y).toBeGreaterThanOrEqual(g.alarm.y);
    const note: TextItem = { kind: "note", box: g.links[0]?.note ?? g.alarm, lines: ["client deadline", "1.000 s left"], tone: "caution", lift: false };
    expect(hiddenChip(g, 123, { fixed: [], cars: [], signals: [], texts: [wide, note] }, long)).toBeNull();
  });
});
