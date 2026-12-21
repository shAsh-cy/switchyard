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

// The board's rows load on demand (React.lazy): rendering waits for them.
async function render(seq: number, txn: bigint | null = clean?.focusTxn ?? null, stacked = false): Promise<HTMLElement> {
  host ??= document.body.appendChild(document.createElement("div"));
  root ??= createRoot(host);
  await act(async () => {
    root?.render(<EventTable id="board" session={session} run={run} seq={seq} selectedTxn={txn} boards={run.boards} stacked={stacked} />);
    await import("./DepartureRows.tsx");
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
  it("is a table of the payment's messages that have left, the latest first, with its columns named", async () => {
    const model = payments.of(clean.focusTxn);
    if (model === null) throw new Error("no model");
    const seq = model.cars[3]?.send ?? 0;
    const el = await render(seq);
    const table = el.querySelector("table");
    expect(table?.querySelector("caption")?.textContent).toContain(`4 of ${String(model.cars.length)} messages sent`);
    expect([...el.querySelectorAll("th[scope='col']")].map((th) => th.textContent)).toEqual(["Time", "From", "To", "Message", "Outcome"]);
    const rows = [...el.querySelectorAll("tbody tr")];
    expect(rows).toHaveLength(4);
    expect(rows.map((r) => r.getAttribute("aria-rowindex"))).toEqual(["5", "4", "3", "2"]);
    expect(rows[0]?.textContent).toContain(model.cars[3]?.name ?? "?");
  });

  it("marks the row the playhead's event moved, and flips only the cells of that row", async () => {
    const model = payments.of(clean.focusTxn);
    const car = model?.cars[2];
    if (car === undefined) throw new Error("no car");
    const el = await render(car.end);
    const current = el.querySelector("tr[aria-current='true']");
    expect(current?.getAttribute("aria-rowindex")).toBe("4");
    const flips = el.querySelectorAll("[data-flip='true']");
    expect(flips.length).toBeGreaterThan(0);
    expect([...flips].every((c) => c.closest("tr") === current)).toBe(true);
    // A flipping cell shows its new character, with the old one on the leaf that falls away.
    const cell = flips[0];
    expect(cell?.querySelectorAll(".flap-leaf")).toHaveLength(1);
    expect(cell?.querySelector(".flap-leaf")?.textContent).not.toBe(cell?.firstChild?.textContent);
    // One event later nothing flips.
    const after = await render(car.end + 1);
    expect(after.querySelectorAll("[data-flip='true']")).toHaveLength(0);
  });

  it("lays each character on its own cell and gives screen readers whole words", async () => {
    const model = payments.of(clean.focusTxn);
    const el = await render(model?.cars.at(-1)?.end ?? 1);
    const faces = [...el.querySelectorAll<HTMLElement>("tbody .board-flap")];
    expect(faces.length).toBeGreaterThan(4);
    for (const f of faces) {
      const text = f.dataset.text ?? "";
      const cells = [...f.querySelectorAll(".flap-cell")];
      // Settled, the cells spell the text, one character each, padded with blanks to the column's width.
      expect(cells.map((c) => c.firstChild?.textContent ?? "").join("").trimEnd()).toBe(text);
      expect(cells.every((c) => (c.firstChild?.textContent ?? "").length === 1)).toBe(true);
      expect(f.querySelector("[aria-hidden='true']")?.contains(cells[0] ?? null)).toBe(true);
      expect(f.querySelector(".sr-only")?.textContent).toBe(text);
    }
  });

  it("moves the playhead to the event that sent or ended a message, and selects it", async () => {
    const model = payments.of(clean.focusTxn);
    const car = model?.cars[1];
    if (car === undefined) throw new Error("no car");
    const el = await render(car.end + 1);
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

  it("names each button by the words it shows first, then what it does", async () => {
    const model = payments.of(clean.focusTxn);
    const el = await render(model?.cars.at(-1)?.end ?? 1);
    const buttons = [...el.querySelectorAll("tbody button")];
    expect(buttons.length).toBeGreaterThan(2);
    for (const b of buttons) {
      const shown = b.querySelector<HTMLElement>(".board-flap")?.dataset.text ?? "";
      expect(shown).not.toBe("");
      expect(b.getAttribute("aria-label")?.startsWith(`${shown}: go to event `), `${shown} in ${b.getAttribute("aria-label") ?? ""}`).toBe(true);
    }
  });

  it("puts the stations under the message on a narrow screen", async () => {
    const model = payments.of(clean.focusTxn);
    const el = await render(model?.cars[0]?.send ?? 1, clean.focusTxn, true);
    expect([...el.querySelectorAll("th[scope='col']")].map((th) => th.textContent)).toEqual(["Time", "Message, from and to", "Outcome"]);
    expect(el.querySelector("tbody tr")?.textContent).toMatch(/ to /);
  });

  it("writes its words in the board's plain text, not in the signal colours", async () => {
    const model = payments.of(clean.focusTxn);
    const el = await render(model?.cars.at(-1)?.end ?? 1);
    const words = [...el.querySelectorAll<HTMLElement>(".board-flap")];
    expect(words.length).toBeGreaterThan(4);
    for (const w of words) expect(w.style.color, w.textContent).toBe("");
  });

  it("draws every key that goes to an event the same way and says what they do", async () => {
    const model = payments.of(clean.focusTxn);
    const el = await render(model?.cars.at(-1)?.end ?? 1);
    const keys = [...el.querySelectorAll("tbody button")];
    expect(keys.length).toBeGreaterThan(2);
    for (const k of keys) {
      expect(k.parentElement?.className).toBe("board-go");
      expect(k.getAttribute("style")).toBeNull();
      // Its tooltip says where it goes, the event its name gives.
      const to = /go to event (\d+),/.exec(k.getAttribute("aria-label") ?? "")?.[1];
      expect(k.getAttribute("title")).toBe(`Go to event ${to ?? "?"}`);
    }
    expect(el.querySelector("caption")?.textContent).toContain("A time or an outcome goes to its event.");
  });

  it("keeps every row one line of cells, a cut message whole in its tooltip and the screen reader's text", async () => {
    const model = payments.of(clean.focusTxn);
    const el = await render(model?.cars.at(-1)?.end ?? 1);
    const messages = [...el.querySelectorAll<HTMLElement>("tbody tr td:nth-child(4) .board-flap")];
    expect(messages.length).toBeGreaterThan(4);
    const lengths = new Set(messages.map((m) => m.querySelectorAll(".flap-cell").length));
    expect(lengths.size).toBe(1);
    for (const m of messages) {
      const text = m.dataset.text ?? "";
      expect(m.querySelector(".sr-only")?.textContent).toBe(text);
      if (m.getAttribute("title") !== null) expect(m.getAttribute("title")).toBe(text);
    }
  });

  it("shows its caption over a scroll box that holds only the header and the rows, the table still named by it", async () => {
    const model = payments.of(clean.focusTxn);
    const el = await render(model?.cars.at(-1)?.end ?? 1);
    const shown = el.querySelector(".board-caption");
    const box = el.querySelector<HTMLElement>(".board-scroll");
    expect(shown?.getAttribute("aria-hidden")).toBe("true");
    expect(shown?.textContent).toBe(el.querySelector("caption")?.textContent);
    expect(box?.contains(shown ?? null)).toBe(false);
    expect(box?.querySelector("table")).not.toBeNull();
    // On a desktop the box scrolls within the board's height (whole rows where it is laid out; e2e/board.spec.ts).
    expect(box?.style.maxHeight).toBe("260px");
    const phone = await render(model?.cars.at(-1)?.end ?? 1, clean.focusTxn, true);
    expect(phone.querySelector<HTMLElement>(".board-scroll")?.style.maxHeight).toBe("");
  });

  it("asks for a payment when none is selected", async () => {
    const el = await render(10, null);
    expect(el.querySelector("table")).toBeNull();
    expect(el.textContent).toContain("Select a payment");
  });
});
