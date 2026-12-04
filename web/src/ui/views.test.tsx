// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { HuntSession } from "../engine/session/huntSession.ts";
import { RecorderSession } from "../engine/session/recorderSession.ts";
import { SandboxSession } from "../engine/session/sandboxSession.ts";
import { Store } from "../engine/session/store.ts";
import { FixtureSimEngine } from "../engine/sim/fixtureEngine.ts";
import { AppNavigator } from "../engine/url/navigator.ts";
import { BrowserUrlStore } from "../engine/url/urlState.ts";
import { caughtBy, measured, mutationTable } from "../engine/model/mutationTable.ts";
import { BugGallery } from "./bugs/BugGallery.tsx";
import { SandboxView } from "./sandbox/SandboxView.tsx";
import { ServicesContext, type Services } from "./services.ts";
import { ThemeController } from "./theme.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function services(): Services {
  const engine = new FixtureSimEngine({
    source: { load: () => Promise.reject(new Error("no fixtures in this test")) },
  });
  return {
    engine,
    recorder: new RecorderSession(engine, { request: () => 0, cancel: () => undefined }),
    hunt: new HuntSession(engine),
    sandbox: new SandboxSession({ baseUrl: undefined, fetch: () => Promise.reject(new Error("unused")) }),
    nav: new AppNavigator(new BrowserUrlStore()),
    theme: new ThemeController(null),
    announcer: new Store(""),
    prefs: { firstRunDone: () => true, setFirstRunDone: () => undefined },
    copy: () => Promise.resolve(false),
  };
}

let container: HTMLDivElement | null = null;

function render(node: React.ReactNode, svc = services()): HTMLDivElement {
  const el = document.createElement("div");
  document.body.append(el);
  container = el;
  act(() => {
    createRoot(el).render(<ServicesContext.Provider value={svc}>{node}</ServicesContext.Provider>);
  });
  return el;
}

afterEach(() => {
  container?.remove();
  container = null;
});

describe("views", () => {
  it("bug gallery shows exactly the numbers in the mutation table", () => {
    const el = render(<BugGallery />);
    expect(el.querySelectorAll("li[data-testid^='bug-']")).toHaveLength(10);
    const status = el.querySelector("[data-testid='table-status']")?.textContent ?? "";
    for (const row of mutationTable.mutations) {
      const card = el.querySelector(`[data-testid='bug-${row.id}']`)?.textContent ?? "";
      const nums = measured(mutationTable, row);
      const caught = el.querySelector(`[data-testid='caught-${row.id}']`)?.textContent ?? "";
      expect(caught).toContain(caughtBy(mutationTable, row)?.text ?? "not yet measured");
      if (nums === null) {
        expect(card).toContain("Detection: not yet measured");
        expect(card).not.toMatch(/Median seeds/);
      } else {
        expect(card).toContain(`Detected${nums.detected}`);
        expect(card).toContain(`Median seeds${nums.medianSeeds}`);
        expect(card).toContain(`Median time${nums.medianMs}`);
      }
    }
    if (mutationTable.measured) {
      expect(status).toContain(`Measured ${mutationTable.generated_at ?? ""} at commit ${mutationTable.commit ?? ""}`);
      expect(status).toContain(mutationTable.command ?? "");
    } else {
      expect(status).toContain("Not yet measured");
    }
  });

  it("bug gallery shows what fired next to what was expected", () => {
    const el = render(<BugGallery />);
    const caught = el.querySelector("[data-testid='caught-M08']")?.textContent ?? "";
    if (!mutationTable.measured) {
      expect(caught).toBe("Caught by: not yet measured");
      return;
    }
    const m08 = mutationTable.mutations.find((r) => r.id === "M08");
    if (m08 === undefined) throw new Error("no M08");
    expect(el.querySelector("[data-testid='expected-M08']")?.textContent).toBe(`Expected to break: ${m08.expected.join(", ")}`);
    for (const code of Object.keys(m08.fired)) expect(caught).toContain(code);
  });

  it("sandbox explains how to run the server when no API URL is set", () => {
    const el = render(<SandboxView />);
    expect(el.querySelector("[data-testid='sandbox-unconfigured']")?.textContent).toContain("make dev");
  });

  it("theme controller toggles the document theme", () => {
    const t = new ThemeController(null);
    expect(document.documentElement.dataset.theme).toBe("dark");
    t.toggle();
    expect(document.documentElement.dataset.theme).toBe("light");
  });
});
