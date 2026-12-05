import { describe, expect, it } from "vitest";
import { happyPath, isNote, PARTICIPANTS } from "./sequence.ts";
import { SEQ_MAX_WIDTH, monoWidth, sequenceLayout, sequenceMinWidth } from "./sequenceLayout.ts";

const items = happyPath();

describe("sequenceLayout", () => {
  it.each([280, 304, 334, 600, 880, 1300])("keeps every head and label inside the drawing for a %i px container", (w) => {
    const l = sequenceLayout(w, items);
    expect(l.width).toBeLessThanOrEqual(Math.max(w, sequenceMinWidth(items)));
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

  it.each([280, 304, 600, 880])("puts the heads in one row without overlaps at %i px", (w) => {
    const l = sequenceLayout(w, items);
    for (let i = 1; i < l.heads.length; i++) {
      const prev = l.heads[i - 1];
      const cur = l.heads[i];
      if (prev === undefined || cur === undefined) continue;
      expect(cur.y).toBe(prev.y);
      expect(prev.x + prev.w / 2).toBeLessThan(cur.x - cur.w / 2);
    }
  });

  it.each([280, 304, 600, 880])("keeps every message label off the lifelines beyond its arrow at %i px", (w) => {
    const l = sequenceLayout(w, items);
    for (const r of l.rows) {
      if (isNote(r.item)) continue;
      const half = monoWidth(r.item.label) / 2;
      for (const h of l.heads) {
        // The arrow itself crosses the lifelines between its ends.
        if (h.x >= Math.min(r.x1, r.x2) && h.x <= Math.max(r.x1, r.x2)) continue;
        expect(h.x < r.labelX - half || h.x > r.labelX + half).toBe(true);
      }
    }
  });

  it("is wider than a phone's container, which scrolls it, and fits a desktop one", () => {
    expect(sequenceLayout(304, items).width).toBeGreaterThan(304);
    expect(sequenceLayout(880, items).width).toBe(880);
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
