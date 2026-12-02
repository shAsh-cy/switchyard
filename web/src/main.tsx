import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { animationFrameScheduler } from "./engine/playback/controller.ts";
import { HuntSession } from "./engine/session/huntSession.ts";
import { RecorderSession } from "./engine/session/recorderSession.ts";
import { SandboxSession } from "./engine/session/sandboxSession.ts";
import { Store } from "./engine/session/store.ts";
import { FetchFixtureSource, FixtureSimEngine } from "./engine/sim/fixtureEngine.ts";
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
} else {
  const theme = new ThemeController(storage());
  const engine = new FixtureSimEngine({
    source: new FetchFixtureSource(),
    // Lets the "WASM failed to load" state be inspected before a WASM build exists.
    ...(params.get("simulate") === "wasm-failure" ? { wasmError: "Simulated failure requested by the URL (simulate=wasm-failure)" } : {}),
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
  if (route.seed !== null && route.profile !== null) {
    void recorder.load(
      { seed: route.seed, profile: route.profile, mutations: route.mutations },
      { at: route.at, txn: route.txn, autoplay: !reduced, atEnd: reduced && route.at === null },
    );
  } else if (story !== undefined) {
    void recorder.load(story, { autoplay: !reduced, atEnd: reduced });
  }

  createRoot(root).render(
    <StrictMode>
      <ServicesContext.Provider value={services}>
        <App />
      </ServicesContext.Provider>
    </StrictMode>,
  );
}
