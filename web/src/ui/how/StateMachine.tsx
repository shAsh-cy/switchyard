import { useState } from "react";
import { stateNames, SwitchState } from "../../gen/constants.ts";
import { diagramEdges, diagramNodes } from "../../engine/model/stateDiagram.ts";
import { transitionKey, type TransitionStory } from "../../engine/model/transitionStories.ts";

const COL_W = 280;
const ROW_H = 150;
const NODE_W = 158;
const NODE_H = 40;
const PAD = 16;

const TERMINAL: ReadonlySet<number> = new Set([SwitchState.SwitchCompleted, SwitchState.SwitchFailed, SwitchState.SwitchReversed]);

interface Point {
  readonly x: number;
  readonly y: number;
}

function centre(state: number): Point {
  const n = diagramNodes.find((d) => d.state === state);
  if (n === undefined) return { x: 0, y: 0 };
  return { x: PAD + n.col * COL_W + NODE_W / 2, y: PAD + n.row * ROW_H + NODE_H / 2 };
}

/** Where the segment from a's centre towards b leaves a's box. */
function boxEdge(a: Point, b: Point): Point {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const sx = dx === 0 ? Infinity : NODE_W / 2 / Math.abs(dx);
  const sy = dy === 0 ? Infinity : NODE_H / 2 / Math.abs(dy);
  const s = Math.min(sx, sy);
  return { x: a.x + dx * s, y: a.y + dy * s };
}

/**
 * Where an edge's label goes: above a horizontal line, beside a vertical one
 * (right of an upward edge, left of a downward one, away from the diagonals
 * that meet the same node), and on a diagonal one.
 */
function labelAt(p: Point, q: Point, mid: Point): { x: number; y: number; anchor: "start" | "middle" | "end" } {
  if (Math.abs(p.y - q.y) < 1) return { x: mid.x, y: mid.y - 9, anchor: "middle" };
  if (Math.abs(p.x - q.x) < 1) return q.y < p.y ? { x: mid.x + 7, y: mid.y, anchor: "start" } : { x: mid.x - 7, y: mid.y, anchor: "end" };
  return { x: mid.x, y: mid.y, anchor: "middle" };
}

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
  const cols = Math.max(...diagramNodes.map((n) => n.col)) + 1;
  const rows = Math.max(...diagramNodes.map((n) => n.row)) + 1;
  const width = PAD * 2 + (cols - 1) * COL_W + NODE_W;
  const height = PAD * 2 + (rows - 1) * ROW_H + NODE_H;

  return (
    <div className="overflow-x-auto">
      <svg
        viewBox={`0 0 ${String(width)} ${String(height)}`}
        className="block h-auto w-full min-w-[640px]"
        role="group"
        aria-label="Switch state machine. Each transition with a story is a link that plays it in the recorder."
        data-testid="state-machine"
      >
        <defs>
          <marker id="sm-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0 0 10 5 0 10z" fill="var(--text-muted)" />
          </marker>
          <marker id="sm-arrow-on" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0 0 10 5 0 10z" fill="var(--accent)" />
          </marker>
        </defs>
        {diagramEdges.map((e) => {
          const key = transitionKey(e.from, e.to);
          const story = stories?.get(key) ?? null;
          const a = centre(e.from);
          const b = centre(e.to);
          const p = boxEdge(a, b);
          const q = boxEdge(b, a);
          const on = active === key;
          const mid = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
          const at = labelAt(p, q, mid);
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
                textAnchor={at.anchor}
                fontSize="12"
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
        {diagramNodes.map((n) => {
          const c = centre(n.state);
          const terminal = TERMINAL.has(n.state);
          const tone = n.state === SwitchState.SwitchCompleted ? "var(--ok)" : terminal ? "var(--warning)" : "var(--lane-switch)";
          return (
            <g key={n.state}>
              <rect
                x={c.x - NODE_W / 2}
                y={c.y - NODE_H / 2}
                width={NODE_W}
                height={NODE_H}
                rx="6"
                fill="var(--surface-2)"
                stroke={tone}
                strokeWidth={terminal ? 2 : 1.5}
              />
              {terminal && (
                <rect x={c.x - NODE_W / 2 + 3} y={c.y - NODE_H / 2 + 3} width={NODE_W - 6} height={NODE_H - 6} rx="4" fill="none" stroke={tone} strokeWidth="1" />
              )}
              <text x={c.x} y={c.y} dy="0.35em" textAnchor="middle" fontSize="13" fontWeight="600" fontFamily="var(--font-code)" fill="var(--text)">
                {stateNames[n.state] ?? String(n.state)}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
