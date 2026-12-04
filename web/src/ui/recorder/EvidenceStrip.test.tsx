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
  it("shows one pending note for an unmeasured soak, and the mutation figure", () => {
    const e = readEvidence({ measured: false, command: null, result: null }, mutations);
    const el = render(<EvidenceStrip onWatchBug={null} evidence={e} />);
    const pending = el.querySelector("[data-testid='soak-pending']");
    expect(pending?.textContent).toContain("Soak run pending");
    expect(el.textContent).toContain("1 of 2");
    expect(el.textContent).not.toContain("Events simulated");
    expect(el.textContent).not.toContain("Seeds searched");
  });

  it("shows the soak's figures once it is measured", () => {
    const e = readEvidence({ measured: true, command: "make soak", result: { seeds: 12_000, events: 4_500_000, violation: null } }, mutations);
    const el = render(<EvidenceStrip onWatchBug={null} evidence={e} />);
    expect(el.querySelector("[data-testid='soak-pending']")).toBeNull();
    expect(el.textContent).toContain("Seeds searched, no violation");
    expect(el.textContent).toContain("12.0 thousand");
    expect(el.textContent).toContain("Events simulated");
    expect(el.textContent).toContain("4.5 million");
  });

  it("says the soak found a violation instead of a clean count", () => {
    const e = readEvidence({ measured: true, command: "make soak", result: { seeds: 10, events: 900, violation: { seed: 7 } } }, mutations);
    const el = render(<EvidenceStrip onWatchBug={null} evidence={e} />);
    expect(el.textContent).toContain("Soak found a violation");
    expect(el.textContent).toContain("900");
  });
});
