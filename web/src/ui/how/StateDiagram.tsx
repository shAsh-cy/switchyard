import { Fragment, useId, type ReactNode } from "react";
import { stateNames, SwitchState } from "../../gen/constants.ts";
import { NUMBER_SIZE, stateLayoutFor, type LaidEdge, type Point, type Rect } from "../../engine/model/stateLayout.ts";
import { transitionKey } from "../../engine/model/transitionStories.ts";
import { aspectOf } from "../../engine/payment/parts.ts";
import { useContainerWidth } from "./useContainerWidth.ts";

const TERMINAL: ReadonlySet<number> = new Set([SwitchState.SwitchCompleted, SwitchState.SwitchFailed, SwitchState.SwitchReversed]);

/** A transparent box from the label to the nearest point of its line, so the label and the gap point at the edge. */
function HitBox({ box, at, p, q }: { readonly box: Rect; readonly at: Point; readonly p: Point; readonly q: Point }) {
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  const len2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((at.x - p.x) * dx + (at.y - p.y) * dy) / len2));
  const fx = p.x + dx * t;
  const fy = p.y + dy * t;
  const x1 = Math.min(box.x1, fx);
  const y1 = Math.min(box.y1, fy);
  return <rect x={x1} y={y1} width={Math.max(box.x2, fx) - x1} height={Math.max(box.y2, fy) - y1} fill="transparent" />;
}

/** Width of a monospace digit, as a share of the font size. */
const DIGIT_EM = 0.62;
/** Room either side of a number inside its pill. */
const PILL_PAD = 3;

/** The width of a transition number's pill: a circle for one digit, wider for more. */
function pillWidth(n: number, font: number): number {
  return Math.max(NUMBER_SIZE - 1.5, String(n).length * font * DIGIT_EM + 2 * PILL_PAD);
}

const NONE: ReadonlySet<never> = new Set();

export interface StateDiagramProps {
  /** The drawing's accessible name. */
  readonly label: string;
  /** "group" when transitions are links, "img" when the drawing is a picture only. */
  readonly role?: "group" | "img";
  readonly testId?: string;
  /** Transitions drawn lit in the accent, by transitionKey: the one pointed at, or those a payment took. */
  readonly lit?: ReadonlySet<string>;
  /** Transitions drawn dashed in the control border: for example those no bundled story takes. */
  readonly faint?: ReadonlySet<string>;
  /** Transitions whose number is outlined in the accent: those that are links. */
  readonly linked?: ReadonlySet<string>;
  /** The state a payment is in, drawn with a heavier outline; null or absent for none. */
  readonly current?: number | null;
  /** States a payment has been in. When given, the others are drawn dashed and muted. */
  readonly visited?: ReadonlySet<number>;
  /** Wraps one transition's drawing, for example in a link; by default a group. Carry data-transition={key}. */
  readonly wrap?: (edge: LaidEdge, key: string, body: ReactNode) => ReactNode;
}

const plain = (_e: LaidEdge, key: string, body: ReactNode) => <g data-transition={key}>{body}</g>;

/**
 * The switch state machine of docs/PROTOCOL.md section 4, the one drawing
 * of it: laid out for the width of its container (stateLayoutFor), each
 * transition numbered as in diagramEdges, terminal states with a double
 * border. How it works lays links over it; the recorder lights the
 * transitions and states of the payment selected.
 */
export function StateDiagram({ label, role = "img", testId, lit = NONE, faint = NONE, linked = NONE, current = null, visited, wrap = plain }: StateDiagramProps) {
  const [box, width] = useContainerWidth<HTMLDivElement>();
  const ids = useId();
  const arrow = `${ids}-arrow`;
  const arrowOn = `${ids}-arrow-on`;
  const l = stateLayoutFor(width);
  const { nodeW, nodeH } = l;

  return (
    <div ref={box} className="min-w-0">
      <svg
        viewBox={`0 0 ${String(l.width)} ${String(l.height)}`}
        width={l.width}
        height={l.height}
        className="mx-auto block h-auto max-w-full"
        role={role}
        aria-label={label}
        data-testid={testId}
        data-layout={l.variant}
      >
        <defs>
          <marker id={arrow} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0 0 10 5 0 10z" fill="var(--text-muted)" />
          </marker>
          <marker id={arrowOn} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0 0 10 5 0 10z" fill="var(--accent)" />
          </marker>
        </defs>
        {l.edges.map((e) => {
          const key = transitionKey(e.from, e.to);
          const { p, q, at } = e;
          const on = lit.has(key);
          const dim = faint.has(key);
          const stroke = on ? "var(--accent)" : dim ? "var(--control-border)" : "var(--text-muted)";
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
                strokeDasharray={dim ? "4 4" : undefined}
                markerEnd={`url(#${on ? arrowOn : arrow})`}
              />
              {/* The label sits beside its line; a transparent box over the gap and the label makes both point at the edge. */}
              <HitBox box={e.box} at={at} p={p} q={q} />
              {/* The number, as in a key: outlined in the accent when it is a link, filled when lit. */}
              {/* A pill as wide as its number, so "10" stays inside it; one digit is round. */}
              <rect
                x={e.number.x - pillWidth(e.n, l.labelFont) / 2}
                y={e.number.y - NUMBER_SIZE / 2 + 0.75}
                width={pillWidth(e.n, l.labelFont)}
                height={NUMBER_SIZE - 1.5}
                rx={NUMBER_SIZE / 2 - 0.75}
                fill={on ? "var(--accent)" : "var(--surface-2)"}
                stroke={on || linked.has(key) ? "var(--accent)" : "var(--control-border)"}
                strokeWidth="1.5"
              />
              <text
                x={e.number.x}
                y={e.number.y}
                dy="0.35em"
                textAnchor="middle"
                fontSize={l.labelFont}
                fontWeight={600}
                fontFamily="var(--font-code)"
                fill={on ? "var(--accent-text)" : "var(--text)"}
                data-label={e.labelAt === null ? e.label : undefined}
              >
                {e.n}
              </text>
              {e.labelAt !== null && (
                <text
                  x={e.labelAt.x}
                  y={e.labelAt.y}
                  dy="0.35em"
                  textAnchor="middle"
                  fontSize={l.labelFont}
                  fontFamily="var(--font-code)"
                  fill={on ? "var(--accent)" : "var(--text)"}
                  textDecoration={on && linked.has(key) ? "underline" : undefined}
                  data-label={e.label}
                >
                  {e.text}
                </text>
              )}
            </>
          );
          return <Fragment key={key}>{wrap(e, key, body)}</Fragment>;
        })}
        {l.nodes.map((n) => {
          const terminal = TERMINAL.has(n.state);
          const here = current === n.state;
          const away = visited !== undefined && !visited.has(n.state) && !here;
          // A terminal state takes its lamp's aspect, as the yard's signals do: clear, danger, or reversed.
          const tone = away ? "var(--control-border)" : terminal ? `var(--yard-${aspectOf(n.state)})` : "var(--lane-switch)";
          return (
            <g key={n.state} data-state={n.state} data-aspect={terminal ? aspectOf(n.state) : undefined} data-current={here ? "true" : undefined} data-visited={visited?.has(n.state) === true ? "true" : undefined}>
              <rect
                x={n.x - nodeW / 2}
                y={n.y - nodeH / 2}
                width={nodeW}
                height={nodeH}
                rx="6"
                fill="var(--surface-2)"
                stroke={here ? "var(--accent)" : tone}
                strokeWidth={here ? 3 : terminal ? 2 : 1.5}
                strokeDasharray={away ? "4 3" : undefined}
              />
              {terminal && (
                <rect x={n.x - nodeW / 2 + 3} y={n.y - nodeH / 2 + 3} width={nodeW - 6} height={nodeH - 6} rx="4" fill="none" stroke={tone} strokeWidth="1" />
              )}
              <text
                x={n.x}
                y={n.y}
                dy="0.35em"
                textAnchor="middle"
                fontSize={l.nodeFont}
                fontWeight={here ? 700 : 600}
                fontFamily="var(--font-code)"
                fill={away ? "var(--text-muted)" : "var(--text)"}
              >
                {stateNames[n.state] ?? String(n.state)}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
