// @vitest-environment jsdom
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { STORIES, type StoryId, type StoryInfo } from "../../fixtures/catalog.ts";
import type { FrameScheduler } from "../../engine/playback/controller.ts";
import { RecorderSession } from "../../engine/session/recorderSession.ts";
import { FixtureSimEngine } from "../../engine/sim/fixtureEngine.ts";
import { ConservationMeter } from "./ConservationMeter.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const source = {
  async load(story: StoryInfo) {
    // Under jsdom, asset URLs are not file URLs; vitest runs from web/.
    return new Uint8Array(await readFile(join(process.cwd(), "src/fixtures", story.file))).buffer;
  },
};
const noFrames: FrameScheduler = { request: () => 1, cancel: () => undefined };

async function loaded(id: StoryId) {
  const story = STORIES.find((s) => s.id === id);
  if (story === undefined) throw new Error(id);
  const session = new RecorderSession(new FixtureSimEngine({ source }), noFrames);
  await session.load(story, { txn: story.focusTxn });
  const run = session.run;
  if (run === null) throw new Error("not loaded");
  return { story, session, run };
}

let root: Root | null = null;
let host: HTMLElement | null = null;

function render(el: React.ReactElement): HTMLElement {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() => {
    root?.render(el);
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

describe("the weighbridge", () => {
  it("stays level when every payment of a clean run is done", async () => {
    const { story, session, run } = await loaded("clean");
    const el = render(<ConservationMeter state={session.stateAt(run.decoder.length)} selectedTxn={story.focusTxn} />);
    const meter = el.querySelector("[data-testid='conservation-meter']");
    expect(meter?.getAttribute("role")).toBe("meter");
    expect(meter?.getAttribute("data-fill")).toBe("none");
    expect(meter?.getAttribute("data-tilt")).toBe("0");
    expect(meter?.textContent).toContain("Level: money conserved");
  });

  it("tips by the amount created or destroyed when the caught bug breaks conservation, in the card's small form too", async () => {
    const { story, session, run } = await loaded("bug");
    const state = session.stateAt(run.decoder.length);
    const el = render(<ConservationMeter state={state} selectedTxn={story.focusTxn} compact />);
    const meter = el.querySelector("[data-testid='card-meter']");
    expect(meter?.getAttribute("data-fill")).toBe("imbalance");
    expect(Math.abs(Number(meter?.getAttribute("data-tilt")))).toBeGreaterThan(0);
    expect(meter?.textContent).toMatch(/^Tipped: /);
    expect(el.querySelector("h3")?.textContent).toBe("Conservation");
  });
});
