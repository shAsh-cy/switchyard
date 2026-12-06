// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { Caption } from "../../engine/narration/narrate.ts";
import { Legend } from "./Legend.tsx";
import { CaptionBar } from "./Narration.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement | null = null;

function render(el: React.ReactElement): HTMLElement {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => {
    root?.render(el);
  });
  return host;
}

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  host?.remove();
  root = null;
  host = null;
});

const captions: Caption[] = [
  { seq: 7, text: "The PSP sends Pay to the switch.", tone: "info" },
  { seq: 9, text: "The switch moves the payment to INITIATED.", tone: "info" },
];

describe("CaptionBar", () => {
  const lagging = (el: HTMLElement) => el.querySelector("[data-lagging='true']") !== null;

  it("shows the step on its own event in the text colour", () => {
    const el = render(<CaptionBar captions={captions} current={1} onStep={() => undefined} txn={1n} seq={9} />);
    expect(lagging(el)).toBe(false);
    expect(el.textContent).toContain("INITIATED");
  });

  it("shows the last step muted between two steps, with no counter and no event number (design review 9, H7)", () => {
    const el = render(<CaptionBar captions={captions} current={0} onStep={() => undefined} txn={1n} seq={8} />);
    expect(lagging(el)).toBe(true);
    expect(el.querySelector("[data-lagging='true']")?.className).toContain("text-muted");
    // The position is in the readout only: no "event 7", no "playhead at 8", no "1 / 2".
    expect(el.textContent).not.toMatch(/event \d|playhead|\d+ \/ \d+|step \d+ of/);
  });
});

describe("Legend", () => {
  const names = (el: HTMLElement, id: string) => [...el.querySelectorAll(`[data-testid='${id}'] li`)].map((li) => (li.lastChild?.textContent ?? "").split(":")[0]);

  it("explains the unlabelled count, and keeps a one-line key of the glyphs met first", () => {
    const full = render(<Legend />);
    expect(full.textContent).toContain("+N unlabelled: no room for a label");
    act(() => {
      root?.render(<Legend compact />);
    });
    expect(names(full, "legend-compact")).toEqual(["request", "reply", "lost", "duplicated", "delayed", "state chip", "freeze-frame step", "+N unlabelled"]);
  });

  it("keeps the one-line key a prefix of the full one, for the glyphs present only (design review 10, J7)", () => {
    // A clean payment: nothing lost, duplicated, or delayed, and no freeze-frame.
    const present = new Set(["request", "reply", "state chip", "posting", "timer", "faint", "in flight", "overview"] as const);
    const el = render(<Legend present={present} />);
    const full = names(el, "legend");
    act(() => {
      root?.render(<Legend compact present={present} />);
    });
    const compact = names(el, "legend-compact");
    expect(compact.length).toBeGreaterThan(0);
    expect(full.slice(0, compact.length)).toEqual(compact);
    for (const k of compact) expect(present.has(k as never), k).toBe(true);
    expect(compact).not.toContain("lost");
    expect(compact).not.toContain("freeze-frame step");
  });

  it("lists only the entries present in the view, with the view's meaning of faint", () => {
    const el = render(<Legend present={new Set(["request", "faint", "axis break"])} faint="not reached yet" />);
    const items = [...el.querySelectorAll("[data-testid='legend'] li")].map((li) => li.lastChild?.textContent);
    expect(items).toEqual(["request", "faint: not reached yet", "axis break: idle time cut out"]);
  });
});
