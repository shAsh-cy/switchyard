import { createContext, useContext } from "react";
import type { SimEngine } from "../engine/sim/engine.ts";
import type { HuntSession } from "../engine/session/huntSession.ts";
import type { RecorderSession } from "../engine/session/recorderSession.ts";
import type { SandboxSession } from "../engine/session/sandboxSession.ts";
import type { Store } from "../engine/session/store.ts";
import type { AppNavigator } from "../engine/url/navigator.ts";
import type { ThemeController } from "./theme.ts";

export interface Prefs {
  firstRunDone(): boolean;
  setFirstRunDone(): void;
  /** Whether the page was opened here before: a later visit opens its story paused instead of playing it. */
  visitedBefore(): boolean;
  setVisited(): void;
}

/** Everything the views use, constructed once in main.tsx and injected. */
export interface Services {
  readonly engine: SimEngine;
  readonly recorder: RecorderSession;
  readonly hunt: HuntSession;
  readonly sandbox: SandboxSession;
  readonly nav: AppNavigator;
  readonly theme: ThemeController;
  /** Text for the ARIA live region. */
  readonly announcer: Store<string>;
  readonly prefs: Prefs;
  /** Copies text; resolves false when the clipboard is unavailable. */
  copy(text: string): Promise<boolean>;
}

export const ServicesContext = createContext<Services | null>(null);

export function useServices(): Services {
  const s = useContext(ServicesContext);
  if (s === null) throw new Error("ServicesContext missing");
  return s;
}

export function localPrefs(storage: Storage | null): Prefs {
  const key = "switchyard.firstRun";
  const visited = "switchyard.visited";
  return {
    firstRunDone: () => storage?.getItem(key) === "done",
    setFirstRunDone: () => storage?.setItem(key, "done"),
    // A reader who dismissed the first visit's note has been here before, whatever else is stored.
    visitedBefore: () => storage?.getItem(visited) === "yes" || storage?.getItem(key) === "done",
    setVisited: () => storage?.setItem(visited, "yes"),
  };
}
