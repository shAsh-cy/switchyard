// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { shortcutFor, type KeyLike } from "./shortcuts.ts";

const key = (k: string, target: EventTarget | null = document.body, shift = false): KeyLike => ({
  key: k,
  shiftKey: shift,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  target,
});

describe("shortcutFor", () => {
  it("maps the documented keys", () => {
    expect(shortcutFor(key(" "))).toBe("toggle");
    expect(shortcutFor(key("ArrowLeft"))).toBe("step-back");
    expect(shortcutFor(key("ArrowRight", document.body, true))).toBe("payment-forward");
    expect(shortcutFor(key("/"))).toBe("focus-seed");
    expect(shortcutFor(key("?"))).toBe("help");
    expect(shortcutFor(key("x"))).toBeNull();
  });

  it("leaves typing and native controls alone", () => {
    const input = document.createElement("input");
    expect(shortcutFor(key(" ", input))).toBeNull();
    expect(shortcutFor(key("?", input))).toBeNull();
    const button = document.createElement("button");
    expect(shortcutFor(key(" ", button))).toBeNull();
    expect(shortcutFor(key("ArrowRight", button))).toBe("step-forward");
    const tab = document.createElement("button");
    tab.setAttribute("role", "tab");
    expect(shortcutFor(key("ArrowRight", tab))).toBeNull();
  });

  it("plays or pauses on Space on the playhead slider, which keeps its arrow keys", () => {
    const slider = document.createElement("input");
    slider.type = "range";
    expect(shortcutFor(key(" ", slider))).toBe("toggle");
    expect(shortcutFor(key("ArrowRight", slider))).toBeNull();
    expect(shortcutFor(key("/", slider))).toBe("focus-seed");
    const custom = document.createElement("div");
    custom.setAttribute("role", "slider");
    expect(shortcutFor(key(" ", custom))).toBe("toggle");
    expect(shortcutFor(key("ArrowLeft", custom))).toBeNull();
  });

  it("ignores modified keys", () => {
    expect(shortcutFor({ ...key("ArrowLeft"), ctrlKey: true })).toBeNull();
  });
});
