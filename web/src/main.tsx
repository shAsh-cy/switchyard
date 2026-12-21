import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { animationFrameScheduler } from "./engine/playback/controller.ts";
import { HuntSession } from "./engine/session/huntSession.ts";
import { RecorderSession } from "./engine/session/recorderSession.ts";
import { SandboxSession } from "./engine/session/sandboxSession.ts";
import { Store } from "./engine/session/store.ts";
import { FallbackSimEngine } from "./engine/sim/fallbackEngine.ts";
import { FetchFixtureSource, FixtureSimEngine } from "./engine/sim/fixtureEngine.ts";
import type { SimEngine } from "./engine/sim/engine.ts";
import { CARRIED_TRACE_SELECTOR, PageFixtureSource, carriedTraces } from "./engine/sim/pageFixtures.ts";
import { createWorkerPort, simWasmUrl } from "./engine/wasm/browser.ts";
import { poolSize, startWasmEngine } from "./engine/wasm/wasmEngine.ts";
import { AppNavigator } from "./engine/url/navigator.ts";
import { RouteSync } from "./engine/url/routeSync.ts";
import { BrowserUrlStore } from "./engine/url/urlState.ts";
import { STORIES } from "./fixtures/catalog.ts";
import { App } from "./ui/App.tsx";
import { ServicesContext, localPrefs, type Services } from "./ui/services.ts";
import { ThemeController } from "./ui/theme.ts";

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const root = document.getElementById("root");
if (root === null) throw new Error("#root missing");
const params = new URLSearchParams(window.location.search);

if (params.get("bench") === "timeline") {
  // Benchmark harness for the timeline, loaded only on request.
  void import("./bench/timelineBench.ts").then((m) => { m.mount(root); });
} else if (params.get("bench") === "yard") {
  // Benchmark harness for the yard's renderers, loaded only on request.
  void import("./bench/yardBench.ts").then((m) => { m.mount(root); });
} else {
  const theme = new ThemeController(storage(), typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: light)") : null);
  const engine = new FallbackSimEngine({
    // The first story's trace comes with the page (vite.config.ts), so its run is decoded before React first renders.
    fixtures: new FixtureSimEngine({ source: new PageFixtureSource(new FetchFixtureSource(), carriedTraces(document.querySelectorAll(CARRIED_TRACE_SELECTOR))) }),
    primary: () => startSimulator(params),
  });
  const nav = new AppNavigator(new BrowserUrlStore(), (title) => {
    document.title = title;
  });
  const announcer = new Store("");
  const recorder = new RecorderSession(engine, animationFrameScheduler, announcer);
  const prefs = localPrefs(storage());
  // The first visit plays its story; a later one opens it paused on its first step.
  const laterVisit = prefs.visitedBefore();
  prefs.setVisited();
  const services: Services = {
    engine,
    recorder,
    hunt: new HuntSession(engine),
    sandbox: new SandboxSession({ baseUrl: import.meta.env.VITE_API_URL, fetch: (u, i) => fetch(u, i) }),
    nav,
    theme,
    announcer,
    prefs,
    copy: async (text) => {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        return false;
      }
    },
  };

  // The recorder's run follows the route, back and forward included, and the paused frame is written into the
  // address bar. The run starts loading before React renders: the first story's, carried by the page, is shown by
  // then, so the first frame holds its yard and its steps; another run's fetch starts at once.
  const routes = new RouteSync(nav, recorder, {
    fallback: STORIES[0] ?? null,
    reduced: () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    laterVisit,
  });
  const first = routes.start();
  // Load the simulator once the first trace is on screen and the page is idle, so starting its workers and
  // fetching the other stories do not compete with the first frames. A request that needs it starts it earlier.
  void first.finally(() => {
    whenIdle(() => void engine.start());
  });

  createRoot(root).render(
    <StrictMode>
      <ServicesContext.Provider value={services}>
        <App />
      </ServicesContext.Provider>
    </StrictMode>,
  );
}

/** How long work left for an idle moment may wait for one. */
const IDLE_TIMEOUT_MS = 2000;

/** Runs `work` when the browser is idle, or after IDLE_TIMEOUT_MS at the latest. */
function whenIdle(work: () => void): void {
  if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(work, { timeout: IDLE_TIMEOUT_MS });
  else window.setTimeout(work, 0);
}

/** Compiles sim.wasm and starts the worker pool, or fails with a reason the banner shows. */
function startSimulator(params: URLSearchParams): Promise<SimEngine> {
  // Lets the "WASM failed to load" state be inspected on purpose.
  if (params.get("simulate") === "wasm-failure") {
    return Promise.reject(new Error("Simulated failure requested by the URL (simulate=wasm-failure)"));
  }
  if (typeof WebAssembly !== "object" || typeof Worker !== "function") {
    return Promise.reject(new Error("This browser lacks WebAssembly or Web Workers"));
  }
  if (simWasmUrl === undefined) {
    return Promise.reject(new Error("sim.wasm is not part of this build (run make wasm before building)"));
  }
  return startWasmEngine({
    wasmUrl: simWasmUrl,
    workers: poolSize(navigator.hardwareConcurrency),
    createPort: createWorkerPort,
    stories: STORIES,
  });
}
