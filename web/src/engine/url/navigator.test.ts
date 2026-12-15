import { describe, expect, it } from "vitest";
import { AppNavigator, VIEW_NAMES, titleOf } from "./navigator.ts";
import { VIEWS, defaultUrlState, type UrlState, type UrlStore } from "./urlState.ts";

/** An address bar whose back button is `pop`. */
class PoppingUrlStore implements UrlStore {
  private listener: ((s: UrlState) => void) | null = null;
  private state: UrlState;
  constructor(first: UrlState) {
    this.state = first;
  }
  read(): UrlState {
    return this.state;
  }
  write(s: UrlState): void {
    this.state = s;
  }
  href(): string {
    return "";
  }
  subscribe(listener: (s: UrlState) => void): () => void {
    this.listener = listener;
    return () => {
      this.listener = null;
    };
  }
  pop(s: UrlState): void {
    this.state = s;
    this.listener?.(s);
  }
}

describe("AppNavigator's title", () => {
  it("names every view first, then the app", () => {
    for (const v of VIEWS) expect(titleOf(v)).toBe(`${VIEW_NAMES[v]}, Switchyard`);
    expect(titleOf("hunt")).toBe("Hunt, Switchyard");
    expect(titleOf("how")).toBe("Guide, Switchyard");
  });

  it("titles the first route and each change of view, from a link or the back button, and only those", () => {
    const titles: string[] = [];
    const url = new PoppingUrlStore({ ...defaultUrlState, view: "bugs" });
    const nav = new AppNavigator(url, (t) => titles.push(t));
    expect(titles).toEqual(["Bugs, Switchyard"]);
    nav.go({ view: "hunt" });
    // A change within a view (the recorder's playhead, a hunt's preset) keeps the title.
    nav.go({ at: 12 }, "replace");
    url.pop({ ...defaultUrlState, view: "recorder" });
    expect(titles).toEqual(["Bugs, Switchyard", "Hunt, Switchyard", "Recorder, Switchyard"]);
  });
});
