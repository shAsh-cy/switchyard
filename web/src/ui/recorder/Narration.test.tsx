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
  const at = (el: HTMLElement) => el.querySelector("[data-testid='caption-at']")?.textContent ?? null;

  it("names the caption's own event when the playhead is on another one", () => {
    expect(at(render(<CaptionBar captions={captions} current={1} onStep={() => undefined} txn={1n} seq={9} />))).toBeNull();
  });

  it("says it lags the playhead and names the step's event, without a second counter, between two steps", () => {
    const el = render(<CaptionBar captions={captions} current={0} onStep={() => undefined} txn={1n} seq={8} />);
    expect(at(el)).toBe("Narrating event 7 (playhead at 8):");
    // The step count is in the position readout only.
    expect(el.querySelector("[data-testid='caption-count']")).toBeNull();
    expect(el.textContent).not.toMatch(/\d+ \/ \d+/);
  });
});

describe("Legend", () => {
  it("explains the unlabelled count, and keeps a one-line key of the glyphs met first", () => {
    const full = render(<Legend />);
    expect(full.textContent).toContain("+N unlabelled: no room for a label");
    act(() => {
      root?.render(<Legend compact />);
    });
    const items = [...full.querySelectorAll("[data-testid='legend-compact'] li")].map((li) => li.lastChild?.textContent);
    expect(items).toEqual(["request", "reply", "lost", "duplicated", "delayed", "state chip", "freeze-frame step", "+N unlabelled"]);
  });

  it("lists only the entries present in the view, with the view's meaning of faint", () => {
    const el = render(<Legend present={new Set(["request", "faint", "axis break"])} faint="not reached yet" />);
    const items = [...el.querySelectorAll("[data-testid='legend'] li")].map((li) => li.lastChild?.textContent);
    expect(items).toEqual(["request", "faint: not reached yet", "axis break: idle time cut out"]);
  });
});
