// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { BrowserUrlStore, MAX_FAULT_PHASE_MS, MAX_WORKLOAD, defaultUrlState, formatUrlState, parseUrlState, type UrlState } from "./urlState.ts";

describe("URL state", () => {
  it("parses an empty query as the defaults", () => {
    expect(parseUrlState("")).toEqual(defaultUrlState);
    expect(formatUrlState(defaultUrlState)).toBe("");
  });

  it("round-trips a full deep link", () => {
    const s: UrlState = {
      view: "recorder",
      seed: 18446744073709551615n,
      profile: "swarm",
      mutations: ["M05"],
      at: 89,
      txn: 1n,
      payments: null,
      accounts: null,
      banks: null,
      faultPhaseMs: null,
    };
    const text = formatUrlState(s);
    expect(text).toBe("?seed=18446744073709551615&profile=swarm&mut=M05&at=89&txn=1");
    expect(parseUrlState(text)).toEqual(s);
  });

  it("carries the workload size, and omits it when it is the default", () => {
    const s: UrlState = { ...defaultUrlState, seed: 7n, profile: "calm", payments: 40, accounts: 6, banks: 3 };
    const text = formatUrlState(s);
    expect(text).toBe("?seed=7&profile=calm&payments=40&accounts=6&banks=3");
    expect(parseUrlState(text)).toEqual(s);
    expect(formatUrlState({ ...s, accounts: null, banks: null })).toBe("?seed=7&profile=calm&payments=40");
    expect(parseUrlState("?payments=1")).toMatchObject({ payments: 1, accounts: null, banks: null });
  });

  it("drops workload sizes that are not whole numbers from 1 to the maximum", () => {
    expect(parseUrlState("?payments=0&accounts=-3&banks=x")).toEqual(defaultUrlState);
    expect(parseUrlState(`?payments=${MAX_WORKLOAD + 1}`).payments).toBeNull();
    expect(parseUrlState(`?payments=${MAX_WORKLOAD}`).payments).toBe(MAX_WORKLOAD);
  });

  it("carries the fault phase, where zero is a value and not the default", () => {
    const s: UrlState = { ...defaultUrlState, seed: 7n, payments: 3, faultPhaseMs: 0 };
    const text = formatUrlState(s);
    expect(text).toBe("?seed=7&payments=3&faultPhaseMs=0");
    expect(parseUrlState(text)).toEqual(s);
    expect(parseUrlState("?faultPhaseMs=2500").faultPhaseMs).toBe(2500);
    expect(parseUrlState("?faultPhaseMs=-1").faultPhaseMs).toBeNull();
    expect(parseUrlState(`?faultPhaseMs=${MAX_FAULT_PHASE_MS + 1}`).faultPhaseMs).toBeNull();
  });

  it("orders and de-duplicates mutations canonically", () => {
    const s = parseUrlState("?mut=m10,M02,M02,bogus");
    expect(s.mutations).toEqual(["M02", "M10"]);
    expect(formatUrlState(s)).toBe("?mut=M02,M10");
  });

  it("ignores invalid values instead of throwing", () => {
    expect(parseUrlState("?view=admin&seed=-1&profile=chaos&at=1e9&txn=x")).toEqual(defaultUrlState);
    expect(parseUrlState("?seed=18446744073709551616").seed).toBeNull();
  });

  it("keeps the view for non-recorder pages", () => {
    expect(parseUrlState("?view=hunt&mut=M05")).toMatchObject({ view: "hunt", mutations: ["M05"] });
    expect(formatUrlState({ ...defaultUrlState, view: "bugs" })).toBe("?view=bugs");
  });
});

describe("BrowserUrlStore", () => {
  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("writes, reads back, and builds a share link", () => {
    const store = new BrowserUrlStore();
    const s: UrlState = { ...defaultUrlState, seed: 3n, profile: "swarm", mutations: ["M05"], at: 12 };
    store.write(s, "replace");
    expect(window.location.search).toBe("?seed=3&profile=swarm&mut=M05&at=12");
    expect(store.read()).toEqual(s);
    expect(store.href(s)).toBe(`${window.location.origin}/?seed=3&profile=swarm&mut=M05&at=12`);
  });

  it("notifies on history navigation", () => {
    const store = new BrowserUrlStore();
    const seen: UrlState[] = [];
    const off = store.subscribe((s) => seen.push(s));
    store.write({ ...defaultUrlState, view: "hunt" }, "push");
    window.dispatchEvent(new PopStateEvent("popstate"));
    off();
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(seen).toHaveLength(1);
    expect(seen[0]?.view).toBe("hunt");
  });
});
