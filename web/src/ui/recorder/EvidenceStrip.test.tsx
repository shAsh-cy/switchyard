// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { readEvidence, type MutationsFile } from "../../engine/model/evidence.ts";
import { EvidenceStrip } from "./EvidenceStrip.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mutations: MutationsFile = {
  measured: true,
  command: "make mutation-table",
  mutations: [
    { id: "M01", detected: 0 },
    { id: "M02", detected: 3 },
  ],
};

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

describe("EvidenceStrip", () => {
  const text = (el: HTMLElement, id: string) => el.querySelector(`[data-testid='${id}']`)?.textContent ?? "";

  it("says in one muted line that the soak's figures are not yet measured", () => {
    const e = readEvidence({ measured: false, command: null, result: null }, mutations);
    const el = render(<EvidenceStrip onWatchBug={null} evidence={e} />);
    expect(text(el, "evidence-mutations")).toBe("Mutations caught1 of 2");
    // No empty stats: the two soak figures are one line of text, not two labelled values.
    expect(el.querySelector("[data-testid='evidence-seeds']")).toBeNull();
    expect(el.querySelector("[data-testid='evidence-events']")).toBeNull();
    expect(el.querySelectorAll("dl > div > dt")).toHaveLength(1);
    const soak = el.querySelector("[data-testid='evidence-soak']");
    expect(soak?.textContent).toBe("Soak search: not yet measured");
    expect(soak?.className).toContain("text-muted");
    // One name per figure at every width: no short label hidden on phones.
    expect(el.querySelectorAll("dt .sm\\:hidden")).toHaveLength(0);
  });

  it("lights one lamp per mutation of the table, clear where a search caught it", () => {
    const e = readEvidence({ measured: false, command: null, result: null }, mutations);
    const el = render(<EvidenceStrip onWatchBug={null} evidence={e} />);
    const lamps = [...el.querySelectorAll<HTMLElement>("[data-testid='evidence-lamps'] [data-aspect]")].map((l) => l.dataset.aspect);
    expect(lamps).toEqual(["dark", "clear"]);
    // The figure is on flaps and reads as the number.
    expect(el.querySelector("[data-testid='evidence-mutations'] .ui-flap")?.textContent).toBe("1");
  });

  it("names the main action in full for assistive technology at every width", () => {
    const e = readEvidence({ measured: false, command: null, result: null }, mutations);
    const el = render(<EvidenceStrip onWatchBug={() => undefined} evidence={e} />);
    expect(el.querySelector("[data-testid='watch-bug']")?.getAttribute("aria-label")).toBe("Watch a bug get caught");
    // The visible label is whole on a phone too: "Watch a bug" alone loses the point.
    expect(el.querySelector("[data-testid='watch-bug']")?.textContent).toBe("Watch a bug get caught");
    expect(el.querySelector("[data-testid='watch-bug'] .hidden")).toBeNull();
  });

  it("shows the soak's figures once it is measured", () => {
    const measured = { measured: true, command: "make soak", result: { seeds: 12_000, events: 4_500_000, violation: null } };
    const el = render(<EvidenceStrip onWatchBug={null} evidence={readEvidence(measured, mutations)} />);
    expect(el.textContent).not.toContain("not yet measured");
    expect(text(el, "evidence-seeds")).toBe("Seeds searched, no violation12.0 thousand");
    expect(text(el, "evidence-events")).toBe("Events simulated4.5 million");
  });

  it("says the soak found a violation instead of a clean count", () => {
    const e = readEvidence({ measured: true, command: "make soak", result: { seeds: 10, events: 900, violation: { seed: 7 } } }, mutations);
    const el = render(<EvidenceStrip onWatchBug={null} evidence={e} />);
    expect(text(el, "evidence-seeds")).toContain("soak found a violation");
    expect(text(el, "evidence-events")).toContain("900");
  });
});
