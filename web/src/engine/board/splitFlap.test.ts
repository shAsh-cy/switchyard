import { describe, expect, it } from "vitest";
import { ELLIPSIS, FLIP_MS, FLIP_SETTLE_MS, FLIP_STAGGER_MAX_MS, FLIP_STAGGER_MS, SplitFlap, type FlapFace } from "./splitFlap.ts";

const cells = (f: FlapFace) => f.words.flat();
const shown = (f: FlapFace) => cells(f).map((c) => c.ch).join("");
const words = (f: FlapFace) => f.words.map((w) => w.map((c) => c.ch).join(""));

describe("a split-flap face", () => {
  it("lays every character on its own cell, a word and its blank together", () => {
    const f = new SplitFlap().face("on the line");
    expect(f.text).toBe("on the line");
    expect(shown(f)).toBe("on the line");
    expect(words(f)).toEqual(["on ", "the ", "line"]);
    expect(f.flips).toBe(false);
    expect(cells(f).every((c) => c.from === null && c.delayMs === 0)).toBe(true);
  });

  it("pads to its column's width with blanks that stay on the text's last line", () => {
    const f = new SplitFlap().face("psp", { width: 6 });
    expect(shown(f)).toBe("psp   ");
    expect(words(f)).toEqual(["psp   "]);
    expect(f.text).toBe("psp");
  });

  it("cuts a text longer than its column to one cell less and an ellipsis cell, keeping the whole text", () => {
    const f = new SplitFlap().face("CreditReply CREDITED, answering trip 10", { width: 16 });
    expect(shown(f)).toBe(`CreditReply CRE${ELLIPSIS}`);
    expect(cells(f)).toHaveLength(16);
    expect(f.text).toBe("CreditReply CREDITED, answering trip 10");
    expect(f.cut).toBe(true);
    expect(new SplitFlap().face("Credit", { width: 16 }).cut).toBe(false);
    expect(new SplitFlap().face("CreditReply CREDITED, answering trip 10").cut).toBe(false);
  });

  it("flips a cut text from the old text as its column showed it", () => {
    const f = new SplitFlap().face("duplicate, ignored", { width: 11 }, "on the line");
    expect(shown(f)).toBe(`duplicate,${ELLIPSIS}`);
    expect(cells(f).at(-1)?.from).toBe("e");
  });

  it("keeps the face of a text that does not change, so a still row keeps its identity", () => {
    const flap = new SplitFlap();
    const fit = { width: 6 };
    expect(flap.face("bank1", fit)).toBe(flap.face("bank1", fit));
    expect(flap.face("bank1", fit, "bank1")).toBe(flap.face("bank1", fit));
    expect(flap.face("bank1")).not.toBe(flap.face("bank1", fit));
  });

  it("flips only the cells whose character changes, each from the character it showed", () => {
    const f = new SplitFlap().face("delivered", { width: 11 }, "on the line");
    expect(f.flips).toBe(true);
    const c = cells(f);
    // The sixth cell is an "e" before and after, so it stays.
    expect(c.map((x) => x.from ?? ".").join("")).toBe("on th. line");
    expect(shown(f)).toBe("delivered  ");
    const same = new SplitFlap().face("abcde", { width: 0 }, "xbcdx");
    expect(cells(same).map((x) => x.from)).toEqual(["x", null, null, null, "x"]);
  });

  it("flips a new row in from blanks, and a shorter old text from blanks past its end", () => {
    const fresh = new SplitFlap().face("Pay", { width: 0 }, "");
    expect(cells(fresh).map((x) => x.from)).toEqual([" ", " ", " "]);
    const longer = new SplitFlap().face("lost", { width: 0 }, "on");
    expect(cells(longer).map((x) => x.from)).toEqual(["o", "n", " ", " "]);
  });

  it("staggers the cells left to right and settles every flip within 300 ms", () => {
    const f = new SplitFlap().face("CreditReply CREDITED, answering trip 2, duplicate", { width: 0 }, "");
    const delays = cells(f).map((c) => c.delayMs);
    expect(delays.slice(0, 3)).toEqual([0, FLIP_STAGGER_MS, 2 * FLIP_STAGGER_MS]);
    expect(Math.max(...delays)).toBe(FLIP_STAGGER_MAX_MS);
    expect(FLIP_SETTLE_MS).toBe(FLIP_MS + FLIP_STAGGER_MAX_MS);
    expect(FLIP_SETTLE_MS).toBeLessThanOrEqual(300);
  });
});
