// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HANDOFF_MS, HuntSession } from "../engine/session/huntSession.ts";
import { RecorderSession } from "../engine/session/recorderSession.ts";
import { SandboxSession } from "../engine/session/sandboxSession.ts";
import type { Payment } from "../engine/api/sandbox.ts";
import { Store } from "../engine/session/store.ts";
import { FixtureSimEngine } from "../engine/sim/fixtureEngine.ts";
import type { EngineStatus, SimEngine } from "../engine/sim/engine.ts";
import { AppNavigator } from "../engine/url/navigator.ts";
import { BrowserUrlStore } from "../engine/url/urlState.ts";
import { mutationTable } from "../engine/model/mutationTable.ts";
import { actorOf, equivalentAdr, equivalentText, firedCounts, formatMs, neverFired } from "../engine/model/mutationFacets.ts";
import { BugGalleryPage as BugGallery } from "./bugs/BugGalleryPage.tsx";
import { HuntPage as HuntView } from "./hunt/HuntPage.tsx";
import { LABEL_CHAR_PX, niceMax } from "./hunt/Sparkline.tsx";
import { SandboxPage as SandboxView } from "./sandbox/SandboxPage.tsx";
import { HowPage as HowItWorks } from "./how/HowPage.tsx";
import { App } from "./App.tsx";
import { RunControls, RUN_UNAVAILABLE } from "./recorder/RunControls.tsx";
import { HUNT_UNAVAILABLE } from "./hooks.ts";
import { InvariantID, SwitchState } from "../gen/constants.ts";
import { isMutationName } from "../engine/sim/params.ts";
import { formatUtcDay } from "../engine/model/dates.ts";
import { STORIES, type StoryInfo } from "../fixtures/catalog.ts";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ServicesContext, type Services } from "./services.ts";
import { ThemeController } from "./theme.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function services(): Services {
  const engine = new FixtureSimEngine({
    source: { load: () => Promise.reject(new Error("no fixtures in this test")) },
  });
  return {
    engine,
    recorder: new RecorderSession(engine, { request: () => 0, cancel: () => undefined }),
    hunt: new HuntSession(engine),
    sandbox: new SandboxSession({ baseUrl: undefined, fetch: () => Promise.reject(new Error("unused")) }),
    nav: new AppNavigator(new BrowserUrlStore()),
    theme: new ThemeController(null),
    announcer: new Store(""),
    prefs: { firstRunDone: () => true, setFirstRunDone: () => undefined, visitedBefore: () => true, setVisited: () => undefined },
    copy: () => Promise.resolve(false),
  };
}

const diskFixtures = {
  async load(story: StoryInfo) {
    // Under jsdom, asset URLs are not file URLs; vitest runs from web/.
    return new Uint8Array(await readFile(join(process.cwd(), "src/fixtures", story.file))).buffer;
  },
};

let container: HTMLDivElement | null = null;

function render(node: React.ReactNode, svc = services()): HTMLDivElement {
  const el = document.createElement("div");
  document.body.append(el);
  container = el;
  act(() => {
    createRoot(el).render(<ServicesContext.Provider value={svc}>{node}</ServicesContext.Provider>);
  });
  return el;
}

afterEach(() => {
  window.history.replaceState(null, "", "/");
  container?.remove();
  container = null;
});

describe("views", () => {
  it("bug gallery shows exactly the numbers in the mutation table", () => {
    const el = render(<BugGallery />);
    expect(el.querySelectorAll("li[data-testid^='bug-']")).toHaveLength(mutationTable.mutations.length);
    const status = el.querySelector("[data-testid='table-status']")?.textContent ?? "";
    for (const row of mutationTable.mutations) {
      const q = (id: string) => el.querySelector(`[data-testid='${id}-${row.id}']`)?.textContent ?? "";
      if (!mutationTable.measured) {
        expect(q("caught")).toContain("not yet measured");
        continue;
      }
      expect(q("detection")).toContain(`${String(row.detected)} of ${String(row.searches)}`);
      expect(q("seeds")).toBe(row.median_seeds === null ? "none" : String(row.median_seeds));
      expect(q("time")).toBe(row.median_ms === null ? "none" : formatMs(row.median_ms));
      expect(q("time")).not.toMatch(/^0 ms$/);
      const fired = firedCounts(row);
      if (fired.length === 0) expect(q("caught")).toContain("none");
      for (const f of fired) expect(q("caught")).toContain(`${f.code} \u00d7${String(f.count)}`);
    }
    if (mutationTable.measured) {
      expect(status).toContain(`Measured on ${formatUtcDay(mutationTable.generated_at ?? "")} at commit ${(mutationTable.commit ?? "").slice(0, 12)}`);
      // The command is behind a disclosure.
      act(() => {
        el.querySelector<HTMLButtonElement>("[aria-controls='table-method']")?.click();
      });
      expect(el.querySelector("[data-testid='table-status']")?.textContent).toContain(mutationTable.command ?? "");
    } else {
      expect(status).toContain("Not yet measured");
    }
  });

  it("bug gallery flags a bug caught only by an invariant it was not expected to break", () => {
    const el = render(<BugGallery />);
    for (const row of mutationTable.mutations) {
      const caught = el.querySelector(`[data-testid='caught-${row.id}']`)?.textContent ?? "";
      const missing = neverFired(row);
      for (const c of missing) expect(caught, row.id).toContain(`${c} never fired first`);
      if (missing.length === 0) expect(caught, row.id).not.toContain("never fired");
      // "also" follows an expected chip; with none before it the list starts "caught by".
      const expectedFired = firedCounts(row).some((f) => f.expected);
      expect(caught.includes("caught by"), row.id).toBe(!expectedFired && firedCounts(row).length > 0);
      if (!expectedFired) expect(caught, row.id).not.toContain("also");
    }
    const m08 = mutationTable.mutations.find((m) => m.id === "M08");
    if (mutationTable.measured && m08 !== undefined && m08.detected > 0 && (m08.fired.I2 ?? 0) === 0) {
      expect(el.querySelector("[data-testid='caught-M08']")?.textContent).toMatch(/^Invariants firedI2 never fired firstcaught byI8/);
    }
  });

  it("names an expected invariant that never fired the same way in How it works as in the gallery", () => {
    window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia;
    const how = render(<HowItWorks />);
    for (const row of mutationTable.mutations) {
      if (row.detected === 0) continue;
      for (const c of neverFired(row)) {
        expect(how.querySelector(`[data-testid='inv-${c}-${row.id}']`)?.textContent, row.id).toContain(`${c} never fired first`);
      }
    }
    // No bare "expected" chip, which read as a good result.
    expect([...how.querySelectorAll("li[data-testid^='inv-I'] *")].some((e) => e.textContent === "expected")).toBe(false);
    how.remove();
  });

  it("bug gallery never shows 0 ms", () => {
    const base = mutationTable.mutations[0];
    if (base === undefined) throw new Error("empty table");
    const table = { ...mutationTable, measured: true, mutations: [{ ...base, id: "M02", detected: 3, median_ms: 0, median_seeds: 1, fired: { I2: 3 } }] };
    const el = render(<BugGallery table={table} />);
    expect(el.querySelector("[data-testid='time-M02']")?.textContent).toBe("under 1 ms");
    expect(el.textContent).not.toMatch(/(^|[^\d.])0 ms/);
  });

  it("bug gallery marks and explains an undetected mutation from its data", () => {
    const base = mutationTable.mutations[0];
    if (base === undefined) throw new Error("empty table");
    const missed = { ...base, id: "M03", detected: 0, median_ms: null, median_seeds: null, fired: {}, notes: "Only a crash between the two writes shows it; see ADR 0017." };
    const caught = { ...base, id: "M04", detected: 20, median_ms: 5, median_seeds: 2, fired: { I3: 20 } };
    const el = render(<BugGallery table={{ ...mutationTable, measured: true, mutations: [missed, caught] }} />);
    expect(el.querySelector("[data-testid='bug-M03']")?.getAttribute("data-undetected")).toBe("true");
    expect(el.querySelector("[data-testid='bug-M04']")?.getAttribute("data-undetected")).toBeNull();
    expect(el.querySelector("[data-testid='reason-M03']")?.textContent).toBe("Only a crash between the two writes shows it; see ADR 0017.");
    expect(el.querySelector("[data-testid='reason-M03'] a[data-adr='0017']")?.getAttribute("href")).toMatch(/docs\/adr$/);
    expect(el.querySelector("[data-testid='undetected']")?.textContent).toContain("1 mutation went undetected");
  });

  it("bug gallery notes an equivalent mutation neutrally, apart from a missed bug", () => {
    const base = mutationTable.mutations[0];
    if (base === undefined) throw new Error("empty table");
    const none = { detected: 0, median_ms: null, median_seeds: null, fired: {} };
    const missed = { ...base, ...none, id: "M03", notes: "Only a crash between the two writes shows it." };
    const equivalent = { ...base, ...none, id: "M05", notes: "This is an equivalent mutation, kept and documented in ADR 0017." };
    const el = render(<BugGallery table={{ ...mutationTable, measured: true, mutations: [missed, equivalent] }} />);
    const alarm = el.querySelector("[data-testid='undetected']");
    const note = el.querySelector("[data-testid='undetectable']");
    expect(alarm?.textContent).toContain("1 mutation went undetected");
    expect(alarm?.querySelector("[data-testid='reason-M05']")).toBeNull();
    expect(note?.textContent).toContain("1 mutation cannot be detected by design");
    expect(note?.querySelector(".ui-lamp")?.getAttribute("data-aspect")).toBe("dark");
    // The row: no alarm tint or edge, a neutral chip, and an unlit lamp.
    const row = el.querySelector<HTMLElement>("[data-testid='bug-M05']");
    expect(row?.getAttribute("data-by-design")).toBe("true");
    expect(row?.style.boxShadow).toBe("");
    expect(row?.querySelector<HTMLElement>("div")?.style.background).toBe("");
    expect(row?.querySelector("[data-not-detected='true']")?.textContent).toBe("Not detectable");
    expect(el.querySelector("[data-testid='detection-M05']")?.getAttribute("data-aspect")).toBe("dark");
    expect(el.querySelector<HTMLElement>("[data-testid='bug-M03']")?.style.boxShadow).toContain("var(--violation)");
    expect(el.querySelector("[data-testid='bug-M03'] [data-not-detected='true']")?.textContent).toBe("Not detected");
  });

  it("bug gallery filters by actor and by invariant", () => {
    const el = render(<BugGallery />);
    const rows = () => el.querySelectorAll("li[data-testid^='bug-']").length;
    const all = rows();
    const switchRows = mutationTable.mutations.filter((m) => actorOf(m) === "switch").length;
    act(() => {
      el.querySelector<HTMLButtonElement>("[data-testid='actor-switch']")?.click();
    });
    expect(rows()).toBe(switchRows);
    expect(el.querySelector("[data-testid='actor-switch']")?.getAttribute("aria-pressed")).toBe("true");
    // The undetected callout follows the filter.
    const missedSwitch = mutationTable.measured ? mutationTable.mutations.filter((m) => m.detected === 0 && actorOf(m) === "switch").length : 0;
    expect(el.querySelector("[data-testid='undetected']") === null).toBe(missedSwitch === 0);
    act(() => {
      el.querySelector<HTMLButtonElement>("[data-testid='actor-switch']")?.click();
    });
    expect(rows()).toBe(all);
    const select = el.querySelector<HTMLSelectElement>("#invariant-filter");
    if (select === null) throw new Error("no invariant filter");
    act(() => {
      select.value = "I10";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(rows()).toBe(mutationTable.mutations.filter((m) => m.expected.includes("I10") || (m.fired.I10 ?? 0) > 0).length);
  });

  it("bug gallery keeps how to read the table behind a collapsed disclosure, with chips framed as examples", () => {
    const el = render(<BugGallery />);
    const guide = el.querySelector<HTMLDetailsElement>("details[data-testid='table-guide']");
    if (guide === null) throw new Error("no table guide");
    expect(guide.open).toBe(false);
    expect(guide.querySelector("summary")?.textContent).toBe("How to read this table");
    const terms = [...guide.querySelectorAll("dt")].map((d) => d.textContent);
    expect(terms).toEqual(["Bug", "Detected", "Invariants fired", "Median seeds", "Median time"]);
    const key = guide.querySelector("[data-testid='chip-key']");
    expect(key?.textContent).toContain(`I8 ×${String(mutationTable.searches)}`);
    expect(key?.textContent).toContain(`fired first in ${String(mutationTable.searches)} of ${String(mutationTable.searches)} searches`);
    // Every chip in the key sits in an example frame, never bare like a row's result.
    const chips = [...(key?.querySelectorAll(".ui-chip") ?? [])];
    expect(chips.length).toBe(5);
    for (const c of chips) expect(c.closest("[data-example='true']"), c.textContent).not.toBeNull();
    expect(el.querySelectorAll("[data-testid='chip-key']")).toHaveLength(1);
  });

  it("bug gallery words an equivalent mutation the same in its row and its detail panel", () => {
    const el = render(<BugGallery />);
    const m01 = mutationTable.mutations.find((m) => m.id === "M01");
    const adr = m01 === undefined ? null : equivalentAdr(m01);
    if (adr === null) throw new Error("M01 is not recorded as an equivalent mutation");
    act(() => {
      el.querySelector<HTMLButtonElement>("[data-testid='toggle-M01']")?.click();
    });
    const wording = equivalentText(adr);
    expect(el.querySelector("[data-testid='expected-M01']")?.textContent).toBe(wording);
    expect(el.querySelector("[data-testid='detail-equivalent-M01']")?.textContent).toBe(wording);
    // The panel neither calls it a miss nor names an invariant it was expected to break.
    const panel = el.querySelector("[data-testid='detail-M01']")?.textContent ?? "";
    expect(panel).not.toContain("Why it was missed");
    expect(panel).not.toContain("Expected:");
  });

  it("bug gallery shows a coloured diff on request", () => {
    const el = render(<BugGallery />);
    const row = mutationTable.mutations.find((m) => m.diff !== "");
    if (row === undefined) return;
    expect(el.querySelector(`[data-testid='detail-${row.id}']`)).toBeNull();
    act(() => {
      el.querySelector<HTMLButtonElement>(`[data-testid='toggle-${row.id}']`)?.click();
    });
    const diff = el.querySelector(`[data-testid='detail-${row.id}'] [data-testid='diff']`);
    expect(diff?.querySelectorAll("[data-kind='add'], [data-kind='del']").length).toBeGreaterThan(0);
    expect(diff?.querySelectorAll("[data-token='keyword']").length).toBeGreaterThan(0);
    expect(el.querySelector(`[data-testid='toggle-${row.id}']`)?.textContent).toBe("Hide diff");
  });

  it("bug gallery draws a detection bar in every row, full, partial, or empty, and states a miss once", () => {
    const el = render(<BugGallery />);
    for (const m of mutationTable.mutations) {
      const cell = el.querySelector(`[data-testid='detection-${m.id}']`);
      expect(cell?.getAttribute("data-bar"), m.id).toBe("true");
      // The signal colour: clear when every search detected the bug, danger when none did, caution between.
      // An equivalent mutation, which no invariant can detect, is unlit rather than an alarm.
      const none = equivalentAdr(m) === null ? "danger" : "dark";
      expect(cell?.getAttribute("data-aspect"), m.id).toBe(m.detected === m.searches ? "clear" : m.detected === 0 ? none : "caution");
      const bar = cell?.querySelector("[role='img']");
      expect(bar?.getAttribute("aria-label"), m.id).toBe(`detected in ${String(m.detected)} of ${String(m.searches)} searches`);
      const fill = bar?.querySelector<HTMLElement>("span")?.style.width;
      expect(fill, m.id).toBe(`${String((m.detected / m.searches) * 100)}%`);
    }
    const missed = mutationTable.mutations.find((m) => m.detected === 0);
    if (missed === undefined) return;
    act(() => {
      el.querySelector<HTMLButtonElement>(`[data-testid='toggle-${missed.id}']`)?.click();
    });
    // The reason is written once, in the undetected callout; the row's detail points to it.
    const reason = el.querySelector(`[data-testid='reason-${missed.id}']`)?.textContent ?? "";
    expect(reason.length).toBeGreaterThan(0);
    const detail = el.querySelector(`[data-testid='detail-reason-${missed.id}']`)?.textContent ?? "";
    expect(detail).not.toContain(reason);
    expect(el.querySelector(`[data-testid='detail-reason-${missed.id}'] a`)?.getAttribute("href")).toBe(equivalentAdr(missed) === null ? "#missed-title" : "#by-design-title");
  });

  it("hunt names the fault profile in a sentence and shows before a hunt the workers it will use", () => {
    const svc = services();
    const el = render(<HuntView preset="M05" />, svc);
    expect(el.querySelector("#hunt-profile-help")?.textContent).toMatch(/^Fault profile [a-z]+: [a-z]/);
    const workers = [...el.querySelectorAll("[data-testid='hunt-progress'] > div")].find((d) => d.querySelector("dt")?.textContent === "Workers");
    expect(workers?.querySelector("dd")?.textContent).toBe(String(svc.engine.capabilities.maxWorkers));
  });

  it("hunt announces state changes, not counters", () => {
    const svc = services();
    const el = render(<HuntView preset="M01" />, svc);
    const live = el.querySelectorAll("[aria-live], [role='status'], [role='alert']");
    expect(live).toHaveLength(1);
    const region = el.querySelector("[data-testid='hunt-status']");
    expect(region?.getAttribute("role")).toBe("status");
    expect(region?.contains(el.querySelector("[data-testid='hunt-progress']") ?? null)).toBe(false);

    const request = { mutation: "M01", profile: "swarm" } as const;
    const progress = (n: number) => ({ seedsExplored: n, seedsPerSecond: n, workers: 1, elapsedMs: n * 10 });
    act(() => {
      svc.hunt.status.set({ kind: "running", request, progress: progress(1) });
    });
    const searching = region?.textContent;
    expect(searching).toBe("Searching for M01");
    act(() => {
      svc.hunt.status.set({ kind: "running", request, progress: progress(500) });
    });
    expect(el.querySelector("[data-testid='hunt-progress']")?.textContent).toContain("500");
    expect(region?.textContent).toBe(searching);
    act(() => {
      svc.hunt.status.set({ kind: "cancelled", request, progress: progress(500) });
    });
    expect(region?.textContent).toBe("Cancelled");
  });

  it("hunt keeps the rate chart with its points after a hunt, or says it was too short to chart", () => {
    const svc = services();
    const el = render(<HuntView preset="M01" />, svc);
    expect(el.querySelector("[data-testid='sparkline-empty']")?.textContent).toBe("A rate chart appears here during a hunt.");
    const request = { mutation: "M01", profile: "swarm" } as const;
    act(() => {
      svc.hunt.status.set({ kind: "cancelled", request, progress: { seedsExplored: 7, seedsPerSecond: 21.7, workers: 4, elapsedMs: 320 } });
    });
    expect(el.querySelector("[data-testid='sparkline-empty']")?.textContent).toBe("Hunt finished in 0.32 s, too short to chart.");
    act(() => {
      svc.hunt.rates.set([10, 20, 15, 30]);
    });
    expect(el.querySelector("[data-testid='sparkline-empty']")).toBeNull();
    expect(el.querySelectorAll("[data-testid='sparkline-point']")).toHaveLength(4);
  });

  it("hunt's rate chart tops its scale at a round value and keeps its label whole in the gutter", () => {
    expect([0, 0.3, 1, 1.2, 4, 7.5, 10, 102.5, 499, 501, 18000].map(niceMax)).toEqual([1, 0.5, 1, 2, 5, 10, 10, 200, 500, 1000, 20000]);
    const svc = services();
    const el = render(<HuntView preset="M01" />, svc);
    const request = { mutation: "M01", profile: "swarm" } as const;
    for (const rates of [[10, 50, 102.5], [9000, 120000, 180000], [0.1, 0.2, 0.3]]) {
      act(() => {
        svc.hunt.status.set({ kind: "running", request, progress: { seedsExplored: 7, seedsPerSecond: 21.7, workers: 4, elapsedMs: 320 } });
        svc.hunt.rates.set(rates);
      });
      const label = el.querySelector("[data-testid='sparkline-max']");
      const text = label?.textContent ?? "";
      expect(text).toBe(`${String(niceMax(Math.max(...rates)))}/s`);
      // The label ends LABEL_GAP left of the plot and starts at or right of the chart's left edge, as Chromium draws
      // the code face (7 px a character, rounded up).
      const x = Number(label?.getAttribute("x"));
      expect(x - text.length * LABEL_CHAR_PX, text).toBeGreaterThanOrEqual(0);
    }
  });

  it("hunt warns before hunting a mutation no measured search detected", () => {
    const missed = mutationTable.mutations.find((m) => m.detected === 0);
    const caught = mutationTable.mutations.find((m) => m.detected > 0);
    if (!mutationTable.measured || missed === undefined || caught === undefined || !isMutationName(missed.id) || !isMutationName(caught.id)) {
      throw new Error("the measured table has a detected and an undetected mutation");
    }
    const warned = render(<HuntView preset={missed.id} />);
    expect(warned.querySelector("[data-testid='hunt-undetected']")?.textContent).toContain(`No invariant caught ${missed.id} in ${String(missed.searches)} measured searches`);
    // The button says how far such a hunt runs.
    expect(warned.querySelector("[data-testid='hunt']")?.textContent).toBe("Hunt (runs to 200,000 seeds)");
    warned.remove();
    const quiet = render(<HuntView preset={caught.id} />);
    expect(quiet.querySelector("[data-testid='hunt-undetected']")).toBeNull();
    expect(quiet.querySelector("[data-testid='hunt']")?.textContent).toBe("Hunt");
  });

  it("marks every undetected mutation as not detected wherever a view lists it, from the table alone", () => {
    window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia;
    const missed = mutationTable.mutations.filter((m) => mutationTable.measured && m.detected === 0).map((m) => m.id);
    const how = render(<HowItWorks />);
    const marked = [...how.querySelectorAll("li[data-testid^='inv-I'][data-undetected='true']")];
    // One entry per invariant the mutation is expected to break, each with the gallery's chip and never a count.
    expect(marked.map((li) => li.getAttribute("data-testid")?.replace(/^inv-I\d+-/, "")).sort()).toEqual(
      mutationTable.mutations.filter((m) => missed.includes(m.id)).flatMap((m) => m.expected.map(() => m.id)).sort(),
    );
    for (const li of marked) {
      const id = li.getAttribute("data-testid")?.replace(/^inv-I\d+-/, "") ?? "";
      const row = mutationTable.mutations.find((m) => m.id === id);
      // An equivalent mutation is not detectable by design: a neutral chip, not the alarm.
      expect(li.querySelector("[data-not-detected='true']")?.textContent).toBe(row !== undefined && equivalentAdr(row) !== null ? "Not detectable" : "Not detected");
      expect(li.textContent).not.toContain("expected");
    }
    how.remove();
    for (const id of missed) {
      if (!isMutationName(id)) continue;
      const hunt = render(<HuntView preset={id} />);
      expect(hunt.querySelector(`#hunt-mutation option[value='${id}']`)?.textContent).toMatch(/\(not detected\)$/);
      // Once, under the picker, where it shows on a phone too; the card about the mutation does not repeat it.
      expect(hunt.querySelectorAll("[data-not-detected='true']")).toHaveLength(1);
      expect(hunt.querySelector("[data-testid='hunt-undetected'] [data-not-detected='true']")).not.toBeNull();
      expect(hunt.querySelector("[data-testid='hunt-measured']")).toBeNull();
      hunt.remove();
    }
    const gallery = render(<BugGallery />);
    for (const id of missed) expect(gallery.querySelector(`[data-testid='bug-${id}'] [data-not-detected='true']`)).not.toBeNull();
    // The equivalent mutation names its decision record, not an invariant it "should break".
    expect(gallery.querySelector("[data-testid='expected-M01']")?.textContent).toBe(equivalentText("0017"));
    expect(gallery.querySelector("[data-testid='expected-M02']")?.textContent).toMatch(/^Should break I\d+/);
  });

  it("hunt draws one row per worker from the engine's lanes, with the violating seed", () => {
    const svc = services();
    const el = render(<HuntView preset="M04" />, svc);
    const request = { mutation: "M04", profile: "swarm" } as const;
    const lane = (i: number, explored: number, found: bigint | null) => ({
      first: BigInt(1 + i),
      step: 3n,
      explored,
      found,
      foundIndex: found === null ? null : Number((found - BigInt(1 + i)) / 3n),
      done: false,
    });
    const lanes = [lane(0, 4, null), lane(1, 5, 14n), lane(2, 3, null)];
    act(() => {
      svc.hunt.status.set({ kind: "running", request, progress: { seedsExplored: 12, seedsPerSecond: 40, workers: 3, elapsedMs: 300, lanes } });
    });
    const rows = el.querySelectorAll("[data-testid^='worker-']");
    expect(rows).toHaveLength(3);
    expect(rows[1]?.getAttribute("data-explored")).toBe("5");
    expect(rows[1]?.textContent).toContain("seeds 2, 5, 8, ...");
    expect(rows[1]?.querySelector("[data-tone='violation']")?.textContent).toBe("seed 14");
    // When a second worker also hits a violation, the found card names it beside the lowest seed.
    const replay = { request: { seed: 14n, profile: "swarm" as const, mutations: ["M04" as const] }, trace: new ArrayBuffer(0), focusTxn: null };
    const twoFound = [lane(0, 4, null), lane(1, 5, 14n), lane(2, 6, 18n)];
    act(() => {
      svc.hunt.status.set({ kind: "found", request, progress: { seedsExplored: 15, seedsPerSecond: 40, workers: 3, elapsedMs: 300, lanes: twoFound }, replay, violation: { seed: 14n, invariant: 3 } });
    });
    expect(el.querySelector("[data-testid='hunt-found']")?.textContent).toContain("Found by worker2");
    expect(el.querySelector("[data-testid='hunt-found-others']")?.textContent).toBe("Worker 3 also hit seed 18. The search reports the lowest violating seed.");
  });

  it("hunt shows the found seed and invariant, and stays when asked", () => {
    vi.useFakeTimers();
    try {
      const svc = services();
      const el = render(<HuntView preset="M04" />, svc);
      const request = { mutation: "M04", profile: "swarm" } as const;
      const replay = { request: { seed: 14n, profile: "swarm" as const, mutations: ["M04" as const] }, trace: new ArrayBuffer(0), focusTxn: null };
      act(() => {
        svc.hunt.status.set({
          kind: "found",
          request,
          progress: { seedsExplored: 12, seedsPerSecond: 40, workers: 3, elapsedMs: 300 },
          replay,
          violation: { seed: 14n, invariant: 3 },
        });
      });
      const found = el.querySelector("[data-testid='hunt-found']")?.textContent ?? "";
      expect(found).toContain("14");
      expect(found).toContain("I3 atomicity");
      // "Violation found" heads the found card; the status line says why the search stopped, so the phrase is not repeated.
      expect(el.querySelector("[data-testid='hunt-status']")?.textContent).toBe("Stopped at seed 14, which broke I3 atomicity");
      expect(el.textContent.split("Violation found").length - 1).toBeLessThanOrEqual(1);
      // A status set from outside a hunt started here is not handed off.
      expect(el.querySelector("[data-testid='hunt-stay']")).toBeNull();
      act(() => {
        vi.advanceTimersByTime(HANDOFF_MS * 2);
      });
      expect(svc.nav.route.get().seed).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  for (const stay of [false, true]) {
    it(stay ? "hunt stays on the page when the reader asks" : "hunt hands a found violation to the recorder", async () => {
      const svc = services();
      const replay = { request: { seed: 14n, profile: "swarm" as const, mutations: ["M04" as const] }, trace: new ArrayBuffer(0), focusTxn: 3n };
      const progress = { seedsExplored: 12, seedsPerSecond: 40, workers: 3, elapsedMs: 300 };
      const engine: SimEngine = {
        ...svc.engine,
        capabilities: svc.engine.capabilities,
        status: svc.engine.status,
        stories: () => svc.engine.stories(),
        replay: () => Promise.resolve(replay),
        hunt: () => Promise.resolve({ found: true, progress, replay, violation: { seed: 14n, invariant: 3 } }),
      };
      const shown: unknown[] = [];
      const recorder = new RecorderSession(engine, { request: () => 0, cancel: () => undefined });
      recorder.show = (r) => { shown.push(r); };
      const el = render(<HuntView preset="M04" />, { ...svc, engine, recorder, hunt: new HuntSession(engine) });
      vi.useFakeTimers();
      try {
        await act(async () => {
          el.querySelector<HTMLButtonElement>("[data-testid='hunt']")?.click();
          await vi.advanceTimersByTimeAsync(0);
        });
        expect(el.querySelector("[data-testid='hunt-handoff']")?.textContent).toContain("Opening in the recorder");
        if (stay) {
          act(() => {
            el.querySelector<HTMLButtonElement>("[data-testid='hunt-stay']")?.click();
          });
        }
        await act(async () => {
          await vi.advanceTimersByTimeAsync(HANDOFF_MS + 10);
        });
        if (stay) {
          expect(shown).toHaveLength(0);
          expect(svc.nav.route.get().seed).toBeNull();
          expect(el.querySelector("[data-testid='hunt-open']")).not.toBeNull();
        } else {
          expect(shown).toEqual([replay]);
          expect(svc.nav.route.get()).toMatchObject({ view: "recorder", seed: 14n, mutations: ["M04"] });
        }
      } finally {
        vi.useRealTimers();
      }
    });
  }

  it("hunt counts only the bundled seeds with the chosen profile", () => {
    const svc = services();
    const el = render(<HuntView preset="M01" />, svc);
    const swarm = svc.engine.stories().filter((s) => s.profile === "swarm").length;
    expect(swarm).toBeLessThan(svc.engine.stories().length);
    expect(el.querySelector("[data-testid='hunt-bundled-count']")?.textContent).toBe(swarm === 1 ? "1 seed" : `${String(swarm)} seeds`);
  });

  it("sandbox explains how to run the server when no API URL is set", () => {
    const el = render(<SandboxView />);
    expect(el.querySelector("[data-testid='sandbox-not-hosted']")?.textContent).toMatch(/^The sandbox API is not hosted on this demo/);
    // Two commands, then one request and its response, each in a block a keyboard can reach and scroll.
    const step = (n: number) => el.querySelector(`[data-testid='sandbox-step-${String(n)}']`)?.textContent;
    expect(step(1)).toBe("SWITCHYARD_WEB_ORIGIN=http://localhost:5173 go run ./cmd/switchyard-server serve -dev");
    expect(step(2)).toBe("cd web && npm ci && VITE_API_URL=http://localhost:8080 npm run dev");
    expect(step(3)).toBeUndefined();
    expect(el.querySelector("[data-testid='sandbox-make-dev']")?.textContent).toContain("make dev");
    expect(el.querySelector("[data-testid='example-request']")?.textContent).toMatch(/^curl -sS -X POST/);
    expect(el.querySelector("[data-testid='example-request']")?.textContent).toContain("'http://localhost:8080/v1/payments'");
    expect(el.querySelector("[data-testid='example-response']")?.textContent).toContain('"status": "COMPLETED"');
    for (const pre of el.querySelectorAll("[data-testid='sandbox-unconfigured'] pre")) {
      expect(pre.getAttribute("tabindex")).toBe("0");
      expect(pre.getAttribute("aria-label")).not.toBe("");
      expect(pre.className).toContain("text-text");
      expect(pre.className).toContain("bg-bg");
    }
    // The page says what a connected sandbox offers instead of standing empty.
    const preview = el.querySelector("[data-testid='sandbox-preview']")?.textContent ?? "";
    expect(preview).toContain("Credit times out");
    expect(preview).toContain("curl");
  });

  it("links to another view without reloading the page, and leaves a modified click to the browser", () => {
    window.history.replaceState(null, "", "/?view=sandbox");
    const svc = services();
    const el = render(<SandboxView />, svc);
    const hunt = [...el.querySelectorAll<HTMLAnchorElement>("[data-testid='sandbox-not-hosted'] a")].find((a) => a.textContent === "hunt a bug");
    expect(hunt?.getAttribute("href")).toMatch(/\?view=hunt$/);
    const modified = new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true });
    hunt?.addEventListener("click", (e) => { e.preventDefault(); }, { once: true });
    act(() => {
      hunt?.dispatchEvent(modified);
    });
    expect(svc.nav.route.get().view).toBe("sandbox");
    act(() => {
      hunt?.click();
    });
    expect(svc.nav.route.get().view).toBe("hunt");
    expect(window.location.search).toBe("?view=hunt");
  });

  it("sandbox offers a retry when the server is unreachable", async () => {
    let up = false;
    const sandbox = new SandboxSession({
      baseUrl: "http://x",
      fetch: () => (up ? Promise.resolve(new Response("{}", { status: 200 })) : Promise.reject(new TypeError("Failed to fetch"))),
      wakeWindowMs: 0,
    });
    /** Runs action, then waits until the connection reaches kind. */
    const until = (kind: string, action: () => void = () => undefined) =>
      act(async () => {
        const reached = new Promise<void>((resolve) => {
          const check = () => {
            if (sandbox.state.get().connection.kind !== kind) return;
            off();
            resolve();
          };
          const off = sandbox.state.subscribe(check);
          check();
        });
        action();
        await reached;
      });
    const el = render(<SandboxView />, { ...services(), sandbox });
    await until("offline");
    const connection = () => el.querySelector("[data-testid='connection']")?.textContent ?? "";
    expect(connection()).toContain("Unreachable");
    const retry = [...el.querySelectorAll("button")].find((b) => b.textContent === "Retry");
    expect(retry).toBeDefined();
    up = true;
    await until("online", () => retry?.click());
    expect(connection()).toContain("Connected to http://x");
  });

  it("sandbox shows a rate limit with its code and Retry-After", async () => {
    const sandbox = new SandboxSession({
      baseUrl: "http://x",
      fetch: (url) =>
        Promise.resolve(
          url.endsWith("/healthz")
            ? new Response("{}", { status: 200 })
            : new Response(JSON.stringify({ type: "about:blank", title: "Too Many Requests", status: 429, code: "rate_limited", detail: "too many sandboxes" }), {
                status: 429,
                headers: { "Retry-After": "42" },
              }),
        ),
    });
    const el = render(<SandboxView />, { ...services(), sandbox });
    await act(async () => {
      await sandbox.createSandbox();
    });
    const card = el.querySelector("[data-testid='sandbox-error']");
    expect(card?.getAttribute("data-kind")).toBe("rate-limited");
    expect(card?.textContent).toContain("HTTP 429");
    expect(card?.textContent).toContain("rate_limited");
    expect(el.querySelector("[data-testid='retry-after']")?.textContent).toContain("42 seconds");
    // The button that would be refused again waits, and counts down the seconds.
    const create = el.querySelector<HTMLButtonElement>("[data-testid='create-sandbox']");
    expect(create?.disabled).toBe(true);
    expect(create?.textContent).toMatch(/^Create a sandbox in 4[12] s$/);
  });

  it("sandbox draws a payment's switch states in order", () => {
    const sandbox = new SandboxSession({ baseUrl: "http://x", fetch: () => Promise.resolve(new Response("{}", { status: 200 })) });
    const at = (ms: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, 0, ms)).toISOString();
    const el = render(<SandboxView />, { ...services(), sandbox });
    act(() => {
      sandbox.state.set({
        ...sandbox.state.get(),
        payment: {
          id: "txn_0000000100000003",
          status: "REVERSED",
          payer: "acc_0000000000000001",
          payee: "acc_0000000000000002",
          amount: 50000,
          scenario: "credit_timeout",
          created_at: at(0),
          transitions: [
            { state: "INITIATED", at: at(0), cause: "Pay from psp" },
            { state: "DEBIT_RESERVED", at: at(4) },
            { state: "CREDIT_UNCERTAIN", at: at(2004), cause: "timer CreditDeadline" },
            { state: "REVERSAL_PENDING", at: at(2010), cause: "CancelReply CANCELLED from bank2" },
            { state: "REVERSED", at: at(2016) },
          ],
        },
      });
    });
    const states = [...el.querySelectorAll("[data-testid='status-timeline'] li[data-state]")];
    // The API reports only the reply; its request is drawn and marked inferred.
    expect(states[3]?.querySelector("[data-inferred='true']")?.textContent).toBe("CreditCancel (inferred)");
    expect(states[0]?.querySelector("[data-inferred]")).toBeNull();
    expect(states.map((li) => li.getAttribute("data-state"))).toEqual(["INITIATED", "DEBIT_RESERVED", "CREDIT_UNCERTAIN", "REVERSAL_PENDING", "REVERSED"]);
    // One unit and precision for the column.
    expect(states[1]?.textContent).toContain("+0.004 s");
    expect(states[2]?.textContent).toContain("+2.004 s");
    // Timers read as in the recorder, with its clock glyph; state chips are the recorder's lane-coloured chips.
    expect(states[2]?.textContent).toContain("credit deadline");
    expect(states[2]?.querySelector("[data-glyph='timer']")).not.toBeNull();
    const chips = [...el.querySelectorAll<HTMLElement>("[data-testid='status-timeline'] .ui-state-chip")];
    expect(chips.map((c) => c.textContent)).toEqual(["INITIATED", "DEBIT_RESERVED", "CREDIT_UNCERTAIN", "REVERSAL_PENDING", "REVERSED"]);
    expect(chips.every((c) => c.style.getPropertyValue("--chip-lane") === "var(--lane-switch)")).toBe(true);
    expect(chips.map((c) => c.getAttribute("data-terminal"))).toEqual([null, null, null, null, "true"]);
    // No status triangles on the timeline: the recorder keeps amber and red for faults and violations.
    expect(el.querySelector("[data-testid='status-timeline'] .ui-chip")).toBeNull();
    expect(el.querySelector("[data-testid='payment-result']")?.getAttribute("data-status")).toBe("REVERSED");
  });

  it("sandbox says what an answer leaves open and asks again only on Check status, one GET each", async () => {
    const at = "2026-01-01T00:00:00.000Z";
    const base: Payment = { id: "txn_0000000100000004", status: "PENDING", payer: "acc_1", payee: "acc_2", amount: 100, created_at: at, transitions: [{ state: "INITIATED", at }] };
    const posted: Payment = { ...base, status: "COMPLETED", transitions: [...base.transitions, { state: "DEBIT_RESERVED", at }, { state: "CREDIT_POSTED", at }] };
    const done: Payment = { ...posted, transitions: [...posted.transitions, { state: "COMPLETED", at }] };
    const answers = [posted, done];
    const urls: string[] = [];
    const sandbox = new SandboxSession({
      baseUrl: "http://x",
      fetch: (url) => {
        if (url.endsWith("/healthz")) return Promise.resolve(new Response('{"status":"ok"}', { status: 200 }));
        urls.push(url);
        return Promise.resolve(new Response(JSON.stringify(answers.shift()), { status: 200 }));
      },
    });
    const el = render(<SandboxView />, { ...services(), sandbox });
    const sb = { sandbox_id: "sbx_1", api_key: "sk_sbx_1", expires_at: "2026-01-02T00:00:00Z", accounts: [] };
    act(() => {
      sandbox.state.set({ ...sandbox.state.get(), connection: { kind: "online" }, sandbox: sb, payment: base, balancesBefore: base.id });
    });
    const note = () => el.querySelector("[data-testid='status-note']");
    expect(note()?.textContent).toContain("Still PENDING after the server's wait of 10 s");
    expect(el.querySelector("[data-testid='balances-before']")?.textContent).toContain(base.id);
    const check = async () => {
      await act(async () => {
        el.querySelector<HTMLButtonElement>("[data-testid='check-status']")?.click();
        await vi.waitFor(() => {
          expect(sandbox.state.get().busy).toBeNull();
        });
      });
    };
    // The status is decided, the switch's trail not yet at its end.
    await check();
    expect(urls).toEqual(["http://x/v1/payments/txn_0000000100000004?wait=10s"]);
    expect(note()?.getAttribute("data-behind")).toBe("CREDIT_POSTED");
    expect(note()?.textContent).toContain("payer bank's commit of the debit is still on its way");
    await check();
    expect(urls).toHaveLength(2);
    expect(note()).toBeNull();
  });

  it("sandbox names accounts by label, marks a payee equal to the payer, and wraps long curl commands", () => {
    const sandbox = new SandboxSession({ baseUrl: "http://x", fetch: () => Promise.resolve(new Response("{}", { status: 200 })) });
    const accounts = [
      { id: "acc_0000000000000001", bank: "bank1" as const, label: "bank1 savings", available: 1_000_000 },
      { id: "acc_0000000000000002", bank: "bank2" as const, label: "bank2 savings", available: 1_000_000 },
    ];
    const el = render(<SandboxView />, { ...services(), sandbox });
    act(() => {
      sandbox.state.set({
        ...sandbox.state.get(),
        sandbox: { sandbox_id: "sbx_1", api_key: "sk_sbx_1", expires_at: "2026-01-02T00:00:00Z", accounts },
        accounts,
        calls: [
          { method: "POST", url: "http://x/v1/payments?wait=5s", headers: { Authorization: "Bearer k", "Idempotency-Key": "k1" }, body: '{"payer":"acc_0000000000000001"}', status: 202 },
        ],
        payment: { id: "txn_1", status: "COMPLETED", payer: accounts[0]?.id ?? "", payee: accounts[1]?.id ?? "", amount: 100, created_at: "2026-01-01T00:00:00Z", transitions: [] },
      });
    });
    const rows = [...el.querySelectorAll("[data-testid='accounts'] tbody tr")];
    expect(rows[0]?.textContent).toContain("bank1 savings");
    expect(rows[0]?.textContent).toContain("acc_0000000000000001");
    expect(el.querySelector("[data-testid='payment-result']")?.textContent).toContain("bank2 savings");
    // The result is also summarised under the form, where Send was pressed.
    const latest = el.querySelector("[data-testid='payment-form']")?.parentElement?.querySelector("[data-testid='latest-result']");
    expect(latest?.getAttribute("data-status")).toBe("COMPLETED");
    expect(latest?.textContent).toContain("1.00 INR from bank1 savings to bank2 savings");
    expect(el.querySelector("[data-testid='curl-command']")?.textContent).toContain(" \\\n  -H");
    // The key instruction appears once a sandbox, and so a key, exists.
    expect(el.querySelector("[data-testid='curl-intro']")?.textContent).toContain("SWITCHYARD_API_KEY");
    expect(el.querySelector("[data-testid='payee-error']")).toBeNull();
    // The form's rupees and the API's paise are tied together where the amount is entered.
    const amount = el.querySelector<HTMLInputElement>("#pay-amount")?.value ?? "";
    const paise = String(Math.round(Number(amount) * 100));
    expect(el.querySelector("[data-testid='amount-help']")?.textContent).toContain(`"amount":${paise}`);
    // The payee list leaves out the payer: payer and payee cannot match.
    const payee = el.querySelector<HTMLSelectElement>("#pay-payee");
    const payer = el.querySelector<HTMLSelectElement>("#pay-payer");
    if (payee === null || payer === null) throw new Error("no payer or payee field");
    expect([...payee.options].map((o) => o.value)).not.toContain(payer.value);
    const before = payee.value;
    act(() => {
      // React tracks the element's own value setter; the prototype's makes it see a change.
      // eslint-disable-next-line @typescript-eslint/unbound-method
      const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
      set?.call(payer, before);
      payer.dispatchEvent(new Event("change", { bubbles: true }));
    });
    // Choosing the payee's account as payer moves the payee to another account.
    expect(payer.value).toBe(before);
    expect(payee.value).not.toBe(before);
    expect([...payee.options].map((o) => o.value)).not.toContain(before);
  });

  it.each([
    ["unconfigured", undefined, false],
    ["configured", "http://localhost:8080", true],
  ])("how it works suggests the sandbox only when one is configured: %s", async (_name, baseUrl, suggests) => {
    window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia;
    const sandbox = new SandboxSession({ baseUrl, fetch: () => Promise.reject(new Error("unused")) });
    const el = render(<HowItWorks />, { ...services(), engine: new FixtureSimEngine({ source: diskFixtures }), sandbox });
    const decline = `injected-${String(SwitchState.SwitchInitiated)}>${String(SwitchState.SwitchFailed)}`;
    const note = () => el.querySelector(`[data-testid='${decline}']`);
    for (let i = 0; i < 100 && note() === null; i++) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });
    }
    expect(note()?.textContent).toMatch(/^No clean bundled story/);
    expect(note()?.textContent.includes("try the sandbox")).toBe(suggests);
  });

  it("how it works links each transition a bundled story takes to that story in the recorder", async () => {
    // jsdom has no matchMedia; the view asks it for reduced motion.
    window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia;
    const svc = services();
    const engine = new FixtureSimEngine({ source: diskFixtures });
    const loads: unknown[] = [];
    const recorder = new RecorderSession(engine, { request: () => 0, cancel: () => undefined });
    recorder.load = (req, opts) => {
      loads.push({ req, opts });
      return Promise.resolve();
    };
    const el = render(<HowItWorks />, { ...svc, engine, recorder });
    const coverage = () => el.querySelector("[data-testid='sm-coverage']")?.textContent ?? "";
    for (let i = 0; i < 100 && coverage().startsWith("Reading"); i++) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });
    }
    expect(el.querySelector("[data-testid='sm-coverage']")?.textContent).toMatch(/^\d+ of \d+ transitions have a story$/);
    const link = el.querySelector<SVGAElement>("[data-testid='state-machine'] a[data-transition]");
    if (link === null) throw new Error("no transition link");
    expect(link.getAttribute("href")).toMatch(/seed=\d+.*txn=\d+/);
    // A story link carries the story's workload, so it replays the bundled trace.
    const params = new URLSearchParams(link.getAttribute("href") ?? "");
    const story = STORIES.find((s) => s.seed === BigInt(params.get("seed") ?? "0"));
    if (story === undefined) throw new Error("transition link names no bundled story");
    expect(params.get("payments")).toBe(String(story.workload.payments));
    expect(params.get("faultPhaseMs")).toBe(String(story.workload.faultPhaseMs));
    act(() => {
      link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    });
    expect(loads).toHaveLength(1);
    expect(svc.nav.route.get().view).toBe("recorder");
    expect(svc.nav.route.get().txn).not.toBeNull();
    // The heading and the invariant cards share one card; the cards sit inside it, one level up.
    const section = el.querySelector("[data-testid='invariants']");
    expect(section?.querySelector("#inv-title")).not.toBeNull();
    for (const id of Object.values(InvariantID).filter((v) => v !== 0)) {
      const card = el.querySelector(`[data-testid='inv-I${String(id)}']`);
      expect(card).not.toBeNull();
      expect(section?.contains(card ?? null)).toBe(true);
      expect(card?.classList.contains("ui-card-2")).toBe(true);
    }
    for (const m of mutationTable.mutations) {
      for (const code of Object.keys(m.fired)) expect(el.querySelector(`[data-testid='inv-${code}-${m.id}']`)).not.toBeNull();
    }
  });

  it("how it works explains every part of the yard, and offers to show the parts its stories draw", async () => {
    window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia;
    const engine = new FixtureSimEngine({ source: diskFixtures });
    const el = render(<HowItWorks />, { ...services(), engine });
    const legend = () => el.querySelector("[data-testid='yard-legend']");
    for (let i = 0; i < 100 && el.querySelector("#legend-moment") === null; i++) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });
    }
    // The stories drawn are named by their titles.
    const options = [...el.querySelectorAll<HTMLOptionElement>("#legend-moment option")].map((o) => o.textContent);
    const title = (id: string) => STORIES.find((s) => s.id === id)?.title ?? "";
    expect(options).toEqual([title("clean"), title("timeout"), `${title("bug")}, before the alarm`, `${title("bug")}, at the alarm`]);
    // A part only some stories draw names them: the buffer stop, locked in the timeout and open in the bug.
    // The open buffer stop, the caught bug's cause, stays drawn at its alarm.
    expect(legend()?.querySelector("[data-testid='legend-drawn-buffer']")?.textContent).toBe(`Drawn in ${title("timeout")}; ${title("bug")}, before the alarm; ${title("bug")}, at the alarm`);
    // Every part has its words once, by id, for the controls over the drawing to point at.
    const glossary = legend()?.querySelector("[data-testid='legend-glossary']");
    expect(glossary?.querySelectorAll("dd[id^='legend-text-']")).toHaveLength(15);
    expect(glossary?.querySelector("#legend-text-points")?.textContent).toContain("state machine");
    expect(glossary?.querySelector("#legend-text-hidden")?.textContent).toContain("counts them in this chip");
    // A part the stories draw is a button that shows it; the alarm is in the bug's story.
    expect(glossary?.querySelector("[data-testid='legend-find-alarm']")).not.toBeNull();
    expect(legend()?.querySelector("[data-testid='legend-detail']")?.textContent).toContain("Nothing chosen yet");
  });

  it("how it works says why the yard could not be drawn", async () => {
    window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia;
    const el = render(<HowItWorks />);
    for (let i = 0; i < 40 && !el.textContent.includes("could not be drawn"); i++) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 25));
      });
    }
    expect(el.querySelector("[data-testid='yard-legend']")?.textContent).toContain("The yard could not be drawn no fixtures in this test");
  });

  it("shows the run form, the Hunt tab, and the gallery's Hunt buttons disabled with the reason when WebAssembly failed", () => {
    window.history.replaceState(null, "", "/?view=bugs");
    const svc = services();
    const engine: SimEngine = {
      capabilities: svc.engine.capabilities,
      status: new Store<EngineStatus>({ state: "wasm-failed", error: "Simulated failure" }),
      stories: () => svc.engine.stories(),
      replay: (r, s) => svc.engine.replay(r, s),
      hunt: (r, p, s) => svc.engine.hunt(r, p, s),
    };
    const failed = { ...svc, engine };
    const form = render(<RunControls initial={null} busy={false} onRun={() => undefined} onShare={() => undefined} shareLink={null} copied={false} />, failed);
    for (const id of ["seed-input", "profile-select", "mutation-select"]) {
      const field = form.querySelector<HTMLInputElement | HTMLSelectElement>(`#${id}`);
      expect(field?.disabled, id).toBe(true);
      expect(field?.getAttribute("aria-describedby"), id).toContain("run-unavailable");
    }
    expect(form.querySelector<HTMLButtonElement>("[data-testid='run']")?.disabled).toBe(true);
    expect(form.querySelector("[data-testid='share']")?.hasAttribute("disabled")).toBe(false);
    expect(form.querySelector("#run-unavailable")?.textContent).toBe(RUN_UNAVAILABLE);
    form.remove();

    const app = render(<App />, failed);
    const hunt = app.querySelector("[data-testid='nav-hunt']");
    expect(hunt?.getAttribute("aria-disabled")).toBe("true");
    expect(hunt?.getAttribute("title")).toBe(HUNT_UNAVAILABLE);
    expect(hunt?.textContent).toContain(HUNT_UNAVAILABLE);
    act(() => {
      hunt?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    });
    expect(failed.nav.route.get().view).toBe("bugs");
    expect(app.querySelector("[data-testid='nav-bugs']")?.hasAttribute("aria-disabled")).toBe(false);
    app.remove();

    const gallery = render(<BugGallery />, failed);
    const button = gallery.querySelector<HTMLButtonElement>("button[aria-label='Hunt M02']");
    expect(button?.disabled).toBe(true);
    expect(button?.title).toBe(HUNT_UNAVAILABLE);
  });

  it("keeps the run form and the Hunt tab enabled while the simulator is available", () => {
    const form = render(<RunControls initial={null} busy={false} onRun={() => undefined} onShare={() => undefined} shareLink={null} copied={false} />);
    expect(form.querySelector<HTMLInputElement>("#seed-input")?.disabled).toBe(false);
    expect(form.querySelector("#run-unavailable")).toBeNull();
  });

  it("theme controller toggles the document theme", () => {
    const t = new ThemeController(null);
    expect(document.documentElement.dataset.theme).toBe("dark");
    t.toggle();
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("theme subscribers see the new theme already applied to the document", () => {
    const t = new ThemeController(null);
    const seen: (string | undefined)[] = [];
    t.theme.subscribe(() => seen.push(document.documentElement.dataset.theme));
    t.toggle();
    t.toggle();
    expect(seen).toEqual(["light", "dark"]);
  });

  it("names each view once, the same in the top bar and the phone's tab bar", () => {
    window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia;
    const app = render(<App />);
    const links = [...app.querySelectorAll("nav[aria-label='Views'] a")];
    expect(links.map((a) => a.textContent)).toEqual(["Recorder", "Hunt", "Bugs", "Sandbox", "Guide"]);
    // One label per link, shown at every width: no class hides it at some widths.
    for (const a of links) expect([...a.querySelectorAll("span")].map((s) => s.className)).toEqual([""]);
    app.remove();
  });

  it("moves focus to the main content on every change of view, from a view, the navigation, or history", () => {
    window.history.replaceState(null, "", "/?view=bugs");
    window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia;
    const svc = services();
    const el = render(<App />, svc);
    const main = el.querySelector<HTMLElement>("#main");
    const other = document.createElement("button");
    el.append(other);
    other.focus();
    // The same view with another route keeps focus where it is.
    act(() => {
      svc.nav.go({ mutations: ["M04"] });
    });
    expect(document.activeElement).toBe(other);
    // A view's own link or button (nav.go).
    act(() => {
      svc.nav.go({ view: "how" });
    });
    expect(document.activeElement).toBe(main);
    // The navigation.
    other.focus();
    act(() => {
      el.querySelector<HTMLAnchorElement>("[data-testid='nav-sandbox']")?.click();
    });
    expect(document.activeElement).toBe(main);
    // Back.
    other.focus();
    act(() => {
      window.history.replaceState(null, "", "/?view=bugs");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(svc.nav.route.get().view).toBe("bugs");
    expect(document.activeElement).toBe(main);
  });
});
