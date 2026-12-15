import { useSyncExternalStore } from "react";
import type { ReadonlyStore } from "../engine/sim/engine.ts";

/** The store's value; re-renders when it changes. Covers every session store and the engine's status. */
export function useStore<T>(store: ReadonlyStore<T>): T {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

/** Why hunting is disabled when the WebAssembly simulator failed to load; the Hunt tab and the gallery's Hunt buttons show it. */
export const HUNT_UNAVAILABLE = "Hunting needs the WebAssembly simulator, which did not load.";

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
