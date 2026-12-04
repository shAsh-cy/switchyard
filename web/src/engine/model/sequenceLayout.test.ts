import { describe, expect, it } from "vitest";
import { happyPath, isNote, PARTICIPANTS } from "./sequence.ts";
import { SEQ_MAX_WIDTH, SEQ_MIN_WIDTH, monoWidth, sequenceLayout } from "./sequenceLayout.ts";

const items = happyPath();

describe("sequenceLayout", () => {
  it.each([280, 304, 334, 600, 880, 1300])("keeps every head and label inside a %i px container", (w) => {
    const l = sequenceLayout(w, items);
    expect(l.width).toBeLessThanOrEqual(Math.max(w, SEQ_MIN_WIDTH));
    for (const h of l.heads) {
      expect(h.x - h.w / 2).toBeGreaterThanOrEqual(0);
      expect(h.x + h.w / 2).toBeLessThanOrEqual(l.width);
    }
    for (const r of l.rows) {
      const half = monoWidth(r.item.label) / 2;
      expect(r.labelX - half).toBeGreaterThanOrEqual(0);
      expect(r.labelX + half).toBeLessThanOrEqual(l.width);
    }
  });

  it.each([280, 304, 600, 880])("never overlaps two heads in the same row at %i px", (w) => {
    const l = sequenceLayout(w, items);
    for (let i = 1; i < l.heads.length; i++) {
      const prev = l.heads.slice(0, i).filter((h) => h.y === l.heads[i]?.y).at(-1);
      const cur = l.heads[i];
      if (prev === undefined || cur === undefined) continue;
      expect(prev.x + prev.w / 2).toBeLessThan(cur.x - cur.w / 2);
    }
  });

  it("alternates the heads on two rows only when the lanes are too close", () => {
    expect(sequenceLayout(304, items).staggered).toBe(true);
    expect(sequenceLayout(880, items).staggered).toBe(false);
  });

  it("orders the lanes as the participants and stops growing at the maximum width", () => {
    const l = sequenceLayout(1300, items);
    expect(l.width).toBe(SEQ_MAX_WIDTH);
    expect(l.heads.map((h) => h.p)).toEqual([...PARTICIPANTS]);
    const xs = l.heads.map((h) => h.x);
    expect([...xs].sort((a, b) => a - b)).toEqual(xs);
  });

  it("draws each message from its sender's lane to its receiver's, one row per item, in order", () => {
    const l = sequenceLayout(600, items);
    expect(l.rows).toHaveLength(items.length);
    l.rows.forEach((r, i) => {
      if (i > 0) expect(r.y).toBeGreaterThan(l.rows[i - 1]?.y ?? 0);
      if (isNote(r.item)) return;
      expect(r.x1).toBe(l.x(r.item.from));
      expect(r.x2).toBe(l.x(r.item.to));
    });
  });

  it("uses the widest size before the first layout", () => {
    expect(sequenceLayout(0, items).width).toBe(SEQ_MAX_WIDTH);
  });
});
