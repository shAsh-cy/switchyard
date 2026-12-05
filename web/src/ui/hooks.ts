import { useCallback, useSyncExternalStore } from "react";
import type { Store } from "../engine/session/store.ts";
import type { EngineStatus, SimEngine } from "../engine/sim/engine.ts";

export function useStore<T>(store: Store<T>): T {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

/** The engine's status; re-renders when it changes (for example when WebAssembly finishes loading). */
export function useEngineStatus(engine: SimEngine): EngineStatus {
  const subscribe = useCallback((cb: () => void) => engine.subscribe(cb), [engine]);
  const get = useCallback(() => engine.status(), [engine]);
  return useSyncExternalStore(subscribe, get, get);
}

/** Why hunting is disabled when the WebAssembly simulator failed to load; the Hunt tab and the gallery's Hunt buttons show it. */
export const HUNT_UNAVAILABLE = "Hunting needs the WebAssembly simulator, which did not load.";

/** The WebAssembly simulator failed to load, so only the bundled stories can be replayed. */
export function useWasmFailed(engine: SimEngine): boolean {
  return useEngineStatus(engine).state === "wasm-failed";
}

function subscribeMedia(query: string) {
  return (cb: () => void) => {
    const m = window.matchMedia(query);
    m.addEventListener("change", cb);
    return () => {
      m.removeEventListener("change", cb);
    };
  };
}

export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    subscribeMedia(query),
    () => window.matchMedia(query).matches,
    () => false,
  );
}

export function useReducedMotion(): boolean {
  return useMediaQuery("(prefers-reduced-motion: reduce)");
}
