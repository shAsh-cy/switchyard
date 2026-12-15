// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { Caption } from "../../engine/payment/captions.ts";
import { Legend } from "./Legend.tsx";
import { CaptionBar, NarrationList } from "./Narration.tsx";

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

  it("shows the last step muted between two steps, with no event number", () => {
    const el = render(<CaptionBar captions={captions} current={0} onStep={() => undefined} txn={1n} seq={8} />);
    expect(lagging(el)).toBe(true);
    expect(el.querySelector("[data-lagging='true']")?.className).toContain("text-muted");
    // The caption names no event and no playhead: no "event 7", no "playhead at 8", no "1 / 2".
    expect(el.querySelector("[data-testid='caption']")?.textContent).not.toMatch(/event \d|playhead|\d+ \/ \d+|step \d+ of/);
  });

  it("counts the steps beside the caption in the position readout's numbering, in body type", () => {
    const el = render(<CaptionBar captions={captions} current={0} onStep={() => undefined} txn={1n} seq={8} />);
    expect(el.querySelector("[data-testid='caption-counter']")?.textContent).toBe("step 1 of 2");
    expect(el.querySelector("[data-testid='caption']")?.className).toContain("text-base");
    const before = render(<CaptionBar captions={captions} current={-1} onStep={() => undefined} txn={1n} seq={3} />);
    expect(before.querySelector("[data-testid='caption-counter']")?.textContent).toBe("before step 1 of 2");
  });

  it("opens the ordered step list from the caption", () => {
    let opened = 0;
    const el = render(<CaptionBar captions={captions} current={0} onStep={() => undefined} txn={1n} seq={7} onAllSteps={() => { opened++; }} allStepsId="steps" />);
    const button = el.querySelector<HTMLButtonElement>("[data-testid='all-steps']");
    expect(button?.textContent).toContain("All steps");
    expect(button?.getAttribute("aria-controls")).toBe("steps");
    expect(button?.getAttribute("aria-expanded")).toBe("false");
    act(() => {
      button?.click();
    });
    expect(opened).toBe(1);
  });
});

describe("NarrationList", () => {
  it("highlights the current step and moves the playhead to a step tapped anywhere on it", () => {
    const picked: number[] = [];
    const el = render(<NarrationList txn={1n} captions={captions} current={0} onStep={(i) => { picked.push(i); }} flow />);
    expect(el.querySelector("[aria-current='step']")?.textContent).toContain("Pay");
    const second = el.querySelector<HTMLButtonElement>("[data-testid='narration-step-2']");
    expect(second?.textContent).toContain("INITIATED");
    act(() => {
      second?.click();
    });
    expect(picked).toEqual([1]);
  });

  it("says whether no payment is selected or the payment has no steps", () => {
    const el = render(<NarrationList txn={null} captions={[]} current={-1} onStep={() => undefined} />);
    expect(el.textContent).toContain("No payment selected.");
    act(() => {
      root?.render(<NarrationList txn={4n} captions={[]} current={-1} onStep={() => undefined} />);
    });
    expect(el.textContent).toContain("This payment has no recorded story steps.");
  });
});

describe("Legend", () => {
  const names = (el: HTMLElement, id: string) => [...el.querySelectorAll(`[data-testid='${id}'] li`)].map((li) => (li.lastChild?.textContent ?? "").split(":")[0]);

  it("explains the unlabelled count, and keeps a one-line key of the glyphs met first", () => {
    const full = render(<Legend />);
    expect(full.textContent).toContain("N labels hidden: no room for them here");
    act(() => {
      root?.render(<Legend compact />);
    });
    expect(names(full, "legend-compact")).toEqual(["request", "reply", "lost", "duplicated", "delayed", "state chip", "freeze-frame step", "N labels hidden"]);
  });

  it("keeps the one-line key a prefix of the full one, for the glyphs present only", () => {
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
    expect(items).toEqual(["request", "faint: not reached yet", "axis break: time cut out; the note under it says how much"]);
  });
});
