// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { SwitchState } from "../../gen/constants.ts";
import { diagramEdges, diagramNodes } from "../../engine/model/stateDiagram.ts";
import { transitionKey } from "../../engine/model/transitionStories.ts";
import { StateDiagram } from "./StateDiagram.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function draw(node: React.ReactNode): HTMLDivElement {
  const el = document.createElement("div");
  document.body.append(el);
  act(() => {
    createRoot(el).render(node);
  });
  return el;
}

describe("StateDiagram", () => {
  it("draws every state and transition, and marks a payment's path", () => {
    const taken = transitionKey(SwitchState.SwitchInitiated, SwitchState.SwitchDebitReserved);
    const visited = new Set<number>([SwitchState.SwitchInitiated, SwitchState.SwitchDebitReserved]);
    const el = draw(<StateDiagram label="Switch state machine of txn 3" testId="sd" lit={new Set([taken])} current={SwitchState.SwitchDebitReserved} visited={visited} />);
    const svg = el.querySelector("[data-testid='sd']");
    expect(svg?.getAttribute("role")).toBe("img");
    expect(svg?.getAttribute("aria-label")).toBe("Switch state machine of txn 3");
    expect(el.querySelectorAll("g[data-transition]")).toHaveLength(diagramEdges.length);
    expect(el.querySelectorAll("g[data-state]")).toHaveLength(diagramNodes.length);
    expect(el.querySelector("[data-current='true']")?.getAttribute("data-state")).toBe(String(SwitchState.SwitchDebitReserved));
    expect([...el.querySelectorAll("[data-visited='true']")].map((g) => g.getAttribute("data-state"))).toEqual([...visited].map(String));
    // The lit transition takes the accent and its own marker; marker ids are the drawing's own.
    const line = el.querySelector(`g[data-transition='${taken}'] line:nth-of-type(2)`);
    expect(line?.getAttribute("stroke")).toBe("var(--accent)");
    const marker = line?.getAttribute("marker-end") ?? "";
    expect(el.querySelector(`marker[id='${marker.slice(5, -1)}']`)).not.toBeNull();
    el.remove();
  });

  it("draws the terminal states in their lamps' aspects, as the yard does", () => {
    const el = draw(<StateDiagram label="x" />);
    const edge = (s: number) => el.querySelector(`g[data-state='${String(s)}'] rect`)?.getAttribute("stroke");
    expect(edge(SwitchState.SwitchCompleted)).toBe("var(--yard-clear)");
    expect(edge(SwitchState.SwitchFailed)).toBe("var(--yard-danger)");
    expect(edge(SwitchState.SwitchReversed)).toBe("var(--yard-reversed)");
    expect(edge(SwitchState.SwitchInitiated)).toBe("var(--lane-switch)");
    el.remove();
  });

  it("lets the caller wrap a transition, as a link", () => {
    const key = transitionKey(SwitchState.SwitchInitiated, SwitchState.SwitchFailed);
    const el = draw(
      <StateDiagram
        label="x"
        role="group"
        linked={new Set([key])}
        wrap={(_e, k, body) => (k === key ? <a href="#t" data-transition={k}>{body}</a> : <g data-transition={k}>{body}</g>)}
      />,
    );
    expect(el.querySelectorAll("a[data-transition]")).toHaveLength(1);
    expect(el.querySelector(`a[data-transition='${key}'] rect:nth-of-type(2)`)?.getAttribute("stroke")).toBe("var(--accent)");
    el.remove();
  });
});
