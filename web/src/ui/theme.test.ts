// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { ThemeController, laneColor, readPalette, readTokens, type SchemeQuery } from "./theme.ts";

describe("theme tokens", () => {
  it("reads the tokens named, from the element's computed style", () => {
    const el = document.createElement("div");
    el.style.setProperty("--yard-clear", " #43d17e ");
    el.style.setProperty("--lane-switch", "#c792ea");
    document.body.append(el);
    try {
      expect(readTokens({ ok: "--yard-clear", none: "--not-a-token" }, el)).toEqual({ ok: "#43d17e", none: "" });
      const p = readPalette(el);
      expect(p.aspects.clear).toBe("#43d17e");
      expect(p.lanes).toHaveLength(5);
      expect(p.lanes[1]).toBe("#c792ea");
    } finally {
      el.remove();
    }
  });

  it("gives each lane its accent, and every bank after bank2 the extra one", () => {
    expect(["psp", "switch", "bank1", "bank2", "bank3", "bank7"].map(laneColor)).toEqual([
      "var(--lane-psp)",
      "var(--lane-switch)",
      "var(--lane-bank1)",
      "var(--lane-bank2)",
      "var(--lane-bank-extra)",
      "var(--lane-bank-extra)",
    ]);
  });
});

/** A colour-scheme preference the test changes, as the operating system would. */
class FakeScheme implements SchemeQuery {
  matches: boolean;
  private readonly listeners: ((e: MediaQueryListEvent) => void)[] = [];
  constructor(light: boolean) {
    this.matches = light;
  }
  addEventListener(_type: string, l: unknown): void {
    this.listeners.push(l as (e: MediaQueryListEvent) => void);
  }
  change(light: boolean): void {
    this.matches = light;
    for (const l of this.listeners) l({ matches: light } as MediaQueryListEvent);
  }
}

function memoryStorage(saved: string | null): Storage {
  const m = new Map<string, string>();
  if (saved !== null) m.set("switchyard.theme", saved);
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
  } as Storage;
}

describe("ThemeController", () => {
  const applied = () => document.documentElement.dataset.theme;

  it("follows the system's colour scheme while no theme is saved, and changes with it", () => {
    const scheme = new FakeScheme(true);
    const t = new ThemeController(memoryStorage(null), scheme);
    expect([t.theme.get(), applied()]).toEqual(["light", "light"]);
    scheme.change(false);
    expect([t.theme.get(), applied()]).toEqual(["dark", "dark"]);
  });

  it("keeps a saved choice over the system's scheme", () => {
    const scheme = new FakeScheme(true);
    const t = new ThemeController(memoryStorage("dark"), scheme);
    expect(t.theme.get()).toBe("dark");
    scheme.change(false);
    scheme.change(true);
    expect(applied()).toBe("dark");
  });

  it("stops following the system once the reader chooses, and saves the choice", () => {
    const scheme = new FakeScheme(false);
    const storage = memoryStorage(null);
    const t = new ThemeController(storage, scheme);
    t.toggle();
    expect(storage.getItem("switchyard.theme")).toBe("light");
    scheme.change(false);
    expect(t.theme.get()).toBe("light");
  });

  it("is dark with no preference to read", () => {
    expect(new ThemeController(null).theme.get()).toBe("dark");
  });
});
