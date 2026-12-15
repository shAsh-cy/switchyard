// @vitest-environment jsdom
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { STORIES, type StoryInfo } from "../../fixtures/catalog.ts";
import type { PaymentModels } from "../../engine/payment/models.ts";
import type { FrameScheduler } from "../../engine/playback/controller.ts";
import { RecorderSession, type LoadedRun } from "../../engine/session/recorderSession.ts";
import { FixtureSimEngine } from "../../engine/sim/fixtureEngine.ts";
import { EventTable } from "./EventTable.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const source = {
  async load(story: StoryInfo) {
    // Under jsdom, asset URLs are not file URLs; vitest runs from web/.
    return new Uint8Array(await readFile(join(process.cwd(), "src/fixtures", story.file))).buffer;
  },
};
const noFrames: FrameScheduler = { request: () => 1, cancel: () => undefined };
const clean = STORIES.find((s) => s.id === "clean");
if (clean === undefined) throw new Error("no clean story");

let root: Root | null = null;
let host: HTMLElement | null = null;
let session: RecorderSession;
let run: LoadedRun;
let payments: PaymentModels;

beforeAll(async () => {
  session = new RecorderSession(new FixtureSimEngine({ source }), noFrames);
  await session.load(clean, { txn: clean.focusTxn });
  if (session.run === null) throw new Error("not loaded");
  run = session.run;
  payments = run.models;
});

function render(seq: number, txn: bigint | null = clean?.focusTxn ?? null, stacked = false): HTMLElement {
  host ??= document.body.appendChild(document.createElement("div"));
  root ??= createRoot(host);
  act(() => {
    root?.render(<EventTable id="board" session={session} run={run} seq={seq} selectedTxn={txn} boards={run.boards} stacked={stacked} />);
  });
  return host;
}

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  host?.remove();
  root = null;
  host = null;
});

describe("the departure board", () => {
  it("is a table of the payment's messages that have left, the latest first, with its columns named", () => {
    const model = payments.of(clean.focusTxn);
    if (model === null) throw new Error("no model");
    const seq = model.cars[3]?.send ?? 0;
    const el = render(seq);
    const table = el.querySelector("table");
    expect(table?.querySelector("caption")?.textContent).toContain(`4 of ${String(model.cars.length)} messages sent`);
    expect([...el.querySelectorAll("th[scope='col']")].map((th) => th.textContent)).toEqual(["Time", "From", "To", "Message", "Outcome"]);
    const rows = [...el.querySelectorAll("tbody tr")];
    expect(rows).toHaveLength(4);
    expect(rows.map((r) => r.getAttribute("aria-rowindex"))).toEqual(["5", "4", "3", "2"]);
    expect(rows[0]?.textContent).toContain(model.cars[3]?.name ?? "?");
  });

  it("marks the row the playhead's event moved, and flaps only the words of a row that changed there", () => {
    const model = payments.of(clean.focusTxn);
    const car = model?.cars[2];
    if (car === undefined) throw new Error("no car");
    const el = render(car.end);
    const current = el.querySelector("tr[aria-current='true']");
    expect(current?.getAttribute("aria-rowindex")).toBe("4");
    expect(current?.querySelector("[data-changed='true']")).not.toBeNull();
    expect(el.querySelectorAll("[data-changed='true']")).toHaveLength(current?.querySelectorAll("[data-changed='true']").length ?? -1);
  });

  it("moves the playhead to the event that sent or ended a message, and selects it", () => {
    const model = payments.of(clean.focusTxn);
    const car = model?.cars[1];
    if (car === undefined) throw new Error("no car");
    const el = render(car.end + 1);
    const go = (label: string) => {
      const b = [...el.querySelectorAll("button")].find((x) => x.getAttribute("aria-label")?.includes(label));
      if (b === undefined) throw new Error(`no button ${label}`);
      act(() => {
        b.click();
      });
    };
    go(`go to event ${String(car.send)},`);
    expect(session.cursor.get().seq).toBe(car.send);
    expect(session.focus.get()).toBe(car.send);
    go(`go to event ${String(car.end)},`);
    expect(session.focus.get()).toBe(car.end);
  });

  it("names each button by the words it shows first, then what it does", () => {
    const model = payments.of(clean.focusTxn);
    const el = render(model?.cars.at(-1)?.end ?? 1);
    const buttons = [...el.querySelectorAll("tbody button")];
    expect(buttons.length).toBeGreaterThan(2);
    for (const b of buttons) {
      const shown = b.textContent.trim();
      expect(shown).not.toBe("");
      expect(b.getAttribute("aria-label")?.startsWith(`${shown}: go to event `), `${shown} in ${b.getAttribute("aria-label") ?? ""}`).toBe(true);
    }
  });

  it("puts the stations under the message on a narrow screen", () => {
    const model = payments.of(clean.focusTxn);
    const el = render(model?.cars[0]?.send ?? 1, clean.focusTxn, true);
    expect([...el.querySelectorAll("th[scope='col']")].map((th) => th.textContent)).toEqual(["Time", "Message, from and to", "Outcome"]);
    expect(el.querySelector("tbody tr")?.textContent).toMatch(/ to /);
  });

  it("writes its words in the board's plain text, not in the signal colours", () => {
    const model = payments.of(clean.focusTxn);
    const el = render(model?.cars.at(-1)?.end ?? 1);
    const words = [...el.querySelectorAll<HTMLElement>(".board-flap")];
    expect(words.length).toBeGreaterThan(4);
    for (const w of words) expect(w.style.color, w.textContent).toBe("");
  });

  it("asks for a payment when none is selected", () => {
    const el = render(10, null);
    expect(el.querySelector("table")).toBeNull();
    expect(el.textContent).toContain("Select a payment");
  });
});
