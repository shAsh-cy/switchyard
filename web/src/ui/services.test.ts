import { describe, expect, it } from "vitest";
import { localPrefs } from "./services.ts";

/** A Storage held in memory, as a browser's localStorage behaves for these keys. */
function memory(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => {
      m.clear();
    },
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => {
      m.delete(k);
    },
    setItem: (k, v) => {
      m.set(k, v);
    },
  };
}

describe("localPrefs", () => {
  it("tells a later visit from the first, by a visit marked before or the first visit's note dismissed", () => {
    const store = memory();
    const first = localPrefs(store);
    expect(first.visitedBefore()).toBe(false);
    first.setVisited();
    expect(localPrefs(store).visitedBefore()).toBe(true);

    const dismissed = memory();
    localPrefs(dismissed).setFirstRunDone();
    expect(localPrefs(dismissed).visitedBefore()).toBe(true);
    expect(localPrefs(null).visitedBefore()).toBe(false);
  });
});
