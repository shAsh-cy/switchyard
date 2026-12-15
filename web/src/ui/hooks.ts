import { useSyncExternalStore } from "react";
import type { ReadonlyStore } from "../engine/sim/engine.ts";

/** The store's value; re-renders when it changes. Covers every session store and the engine's status. */
export function useStore<T>(store: ReadonlyStore<T>): T {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

/** Why hunting is disabled when the WebAssembly simulator failed to load; the Hunt tab and the gallery's Hunt buttons show it. */
export const HUNT_UNAVAILABLE = "Hunting needs the WebAssembly simulator, which did not load.";

/**
 * A media query as a store. One per query string, made on first use, so a
 * view that re-renders keeps the same subscribe function and React does not
 * subscribe again.
 */
class MediaQueryStore implements ReadonlyStore<boolean> {
  private readonly list: MediaQueryList;

  constructor(query: string) {
    this.list = window.matchMedia(query);
  }

  readonly get = (): boolean => this.list.matches;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.list.addEventListener("change", listener);
    return () => {
      this.list.removeEventListener("change", listener);
    };
  };
}

const mediaQueries = new Map<string, MediaQueryStore>();

function mediaQuery(query: string): MediaQueryStore {
  let s = mediaQueries.get(query);
  if (s === undefined) {
    s = new MediaQueryStore(query);
    mediaQueries.set(query, s);
  }
  return s;
}

const serverMatches = () => false;

export function useMediaQuery(query: string): boolean {
  const s = mediaQuery(query);
  return useSyncExternalStore(s.subscribe, s.get, serverMatches);
}

/** DESIGN.md, Motion: the one check JavaScript makes before it animates. */
export function useReducedMotion(): boolean {
  return useMediaQuery("(prefers-reduced-motion: reduce)");
}
