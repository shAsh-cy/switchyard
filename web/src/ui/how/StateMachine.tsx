import { useState } from "react";
import { stateNames, SwitchState } from "../../gen/constants.ts";
import { stateLayoutFor } from "../../engine/model/stateLayout.ts";
import { transitionKey, type TransitionStory } from "../../engine/model/transitionStories.ts";
import { useContainerWidth } from "./useContainerWidth.ts";

const TERMINAL: ReadonlySet<number> = new Set([SwitchState.SwitchCompleted, SwitchState.SwitchFailed, SwitchState.SwitchReversed]);

export interface StateMachineProps {
  readonly stories: ReadonlyMap<string, TransitionStory> | null;
  readonly hrefFor: (t: TransitionStory) => string;
  readonly onPlay: (t: TransitionStory) => void;
}

/**
 * The switch state machine of docs/PROTOCOL.md section 4. Each transition
 * that a bundled story takes is a link that plays that story in the recorder
 * from just before the transition.
 */
export function StateMachine({ stories, hrefFor, onPlay }: StateMachineProps) {
  const [active, setActive] = useState<string | null>(null);
  const [box, width] = useContainerWidth<HTMLDivElement>();
  const l = stateLayoutFor(width);
  const { nodeW, nodeH } = l;

  return (
    <div ref={box} className="min-w-0">
      <svg
        viewBox={`0 0 ${String(l.width)} ${String(l.height)}`}
        width={l.width}
        height={l.height}
        className="mx-auto block h-auto max-w-full"
        role="group"
        aria-label="Switch state machine. Each transition with a story is a link that plays it in the recorder."
        data-testid="state-machine"
        data-layout={l.variant}
      >
        <defs>
          <marker id="sm-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0 0 10 5 0 10z" fill="var(--text-muted)" />
          </marker>
          <marker id="sm-arrow-on" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0 0 10 5 0 10z" fill="var(--accent)" />
          </marker>
        </defs>
        {l.edges.map((e) => {
          const key = transitionKey(e.from, e.to);
          const story = stories?.get(key) ?? null;
          const { p, q, at } = e;
          const on = active === key;
          const stroke = on ? "var(--accent)" : story === null && stories !== null ? "var(--control-border)" : "var(--text-muted)";
          const body = (
            <>
              {/* A wide transparent line makes the edge easy to point at. */}
              <line x1={p.x} y1={p.y} x2={q.x} y2={q.y} stroke="transparent" strokeWidth="16" />
              <line
                x1={p.x}
                y1={p.y}
                x2={q.x}
                y2={q.y}
                stroke={stroke}
                strokeWidth={on ? 2.5 : 1.5}
                strokeDasharray={story === null && stories !== null ? "4 4" : undefined}
                markerEnd={on ? "url(#sm-arrow-on)" : "url(#sm-arrow)"}
              />
              <text
                x={at.x}
                y={at.y}
                dy="0.35em"
                textAnchor="middle"
                fontSize={l.labelFont}
                fontFamily="var(--font-code)"
                fill={on ? "var(--accent)" : "var(--text)"}
                stroke="var(--surface)"
                strokeWidth="5"
                paintOrder="stroke"
                strokeLinejoin="round"
              >
                {e.label}
              </text>
            </>
          );
          if (story === null) {
            return <g key={key} data-transition={key}>{body}</g>;
          }
          return (
            <a
              key={key}
              href={hrefFor(story)}
              data-transition={key}
              aria-label={`${stateNames[e.from] ?? ""} to ${stateNames[e.to] ?? ""} on ${e.label}: play ${story.story.title}`}
              onMouseEnter={() => { setActive(key); }}
              onMouseLeave={() => { setActive(null); }}
              onFocus={() => { setActive(key); }}
              onBlur={() => { setActive(null); }}
              onClick={(ev) => {
                if (ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey) return;
                ev.preventDefault();
                onPlay(story);
              }}
              style={{ cursor: "pointer" }}
            >
              {body}
            </a>
          );
        })}
        {l.nodes.map((n) => {
          const terminal = TERMINAL.has(n.state);
          const tone = n.state === SwitchState.SwitchCompleted ? "var(--ok)" : terminal ? "var(--warning)" : "var(--lane-switch)";
          return (
            <g key={n.state}>
              <rect
                x={n.x - nodeW / 2}
                y={n.y - nodeH / 2}
                width={nodeW}
                height={nodeH}
                rx="6"
                fill="var(--surface-2)"
                stroke={tone}
                strokeWidth={terminal ? 2 : 1.5}
              />
              {terminal && (
                <rect x={n.x - nodeW / 2 + 3} y={n.y - nodeH / 2 + 3} width={nodeW - 6} height={nodeH - 6} rx="4" fill="none" stroke={tone} strokeWidth="1" />
              )}
              <text x={n.x} y={n.y} dy="0.35em" textAnchor="middle" fontSize={l.nodeFont} fontWeight="600" fontFamily="var(--font-code)" fill="var(--text)">
                {stateNames[n.state] ?? String(n.state)}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
