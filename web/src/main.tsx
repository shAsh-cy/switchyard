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
import { createWorkerPort, simWasmUrl } from "./engine/wasm/browser.ts";
import { poolSize, startWasmEngine } from "./engine/wasm/wasmEngine.ts";
import { AppNavigator } from "./engine/url/navigator.ts";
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
  void import("./ui/yard/yardBench.ts").then((m) => { m.mount(root); });
} else {
  const theme = new ThemeController(storage());
  const engine = new FallbackSimEngine({
    fixtures: new FixtureSimEngine({ source: new FetchFixtureSource() }),
    primary: () => startSimulator(params),
  });
  const nav = new AppNavigator(new BrowserUrlStore());
  const recorder = new RecorderSession(engine, animationFrameScheduler);
  const services: Services = {
    engine,
    recorder,
    hunt: new HuntSession(engine),
    sandbox: new SandboxSession({ baseUrl: import.meta.env.VITE_API_URL, fetch: (u, i) => fetch(u, i) }),
    nav,
    theme,
    announcer: new Store(""),
    prefs: localPrefs(storage()),
    copy: async (text) => {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        return false;
      }
    },
  };

  // Start fetching the run before React renders, so first paint is fast.
  const route = nav.route.get();
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const story = STORIES[0];
  let first: Promise<void> = Promise.resolve();
  if (route.seed !== null && route.profile !== null) {
    first = recorder.load(
      { seed: route.seed, profile: route.profile, mutations: route.mutations },
      { at: route.at, txn: route.txn, autoplay: !reduced, atEnd: reduced && route.at === null },
    );
  } else if (story !== undefined) {
    first = recorder.load(story, { autoplay: !reduced, atEnd: reduced });
  }
  // Load the simulator once the first trace is on screen, so its download
  // does not delay first paint. A request that needs it starts it earlier.
  void first.finally(() => engine.start());

  createRoot(root).render(
    <StrictMode>
      <ServicesContext.Provider value={services}>
        <App />
      </ServicesContext.Provider>
    </StrictMode>,
  );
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
