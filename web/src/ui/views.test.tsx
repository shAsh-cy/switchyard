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
import { BugGallery } from "./bugs/BugGallery.tsx";
import { SandboxView } from "./sandbox/SandboxView.tsx";
import { ServicesContext, type Services } from "./services.ts";
import { ThemeController } from "./theme.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function services(wasmError?: string): Services {
  const engine = new FixtureSimEngine({
    source: { load: () => Promise.reject(new Error("no fixtures in this test")) },
    ...(wasmError === undefined ? {} : { wasmError }),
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
  it("bug gallery says not yet measured and shows no invented numbers", () => {
    const el = render(<BugGallery />);
    expect(el.querySelectorAll("li[data-testid^='bug-']")).toHaveLength(10);
    expect(el.textContent).toContain("Not yet measured");
    expect(el.textContent).toContain("Detection: not yet measured");
    expect(el.textContent).not.toMatch(/Median seeds/);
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
