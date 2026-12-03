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
