import { useState } from "react";
import { stateNames, SwitchState } from "../../gen/constants.ts";
import { NUMBER_SIZE, stateLayoutFor, type Point, type Rect } from "../../engine/model/stateLayout.ts";
import { transitionKey, type TransitionStory } from "../../engine/model/transitionStories.ts";
import { useContainerWidth } from "./useContainerWidth.ts";

/** A payer bank's decline of the reserve: the sandbox takes it with an amount over the payer's balance. */
const DECLINE_KEY = transitionKey(SwitchState.SwitchInitiated, SwitchState.SwitchFailed);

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

export interface StateMachineProps {
  readonly stories: ReadonlyMap<string, TransitionStory> | null;
  readonly hrefFor: (t: TransitionStory) => string;
  readonly onPlay: (t: TransitionStory) => void;
}

/**
 * The switch state machine of docs/PROTOCOL.md section 4, with a key that
 * lists every transition and its trigger. Each transition that a bundled
 * story takes is a link, in the drawing and in the key, that plays that
 * story in the recorder from just before the transition. The drawing and the
 * key number the transitions alike (on a phone the drawing shows only the
 * numbers), and pointing at one in either highlights it in both.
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
              {/* The label sits beside its line; a transparent box over the gap and the label makes both point at the edge. */}
              <HitBox box={e.box} at={at} p={p} q={q} />
              {/* The number, as in the key: outlined in the accent when it plays a story, filled when pointed at. */}
              <circle
                cx={e.number.x}
                cy={e.number.y}
                r={NUMBER_SIZE / 2 - 0.75}
                fill={on ? "var(--accent)" : "var(--surface-2)"}
                stroke={on || story !== null ? "var(--accent)" : "var(--control-border)"}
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
                  textDecoration={on ? "underline" : undefined}
                  data-label={e.label}
                >
                  {e.text}
                </text>
              )}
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
              aria-label={`${stateNames[e.from] ?? ""} to ${stateNames[e.to] ?? ""} on ${e.label}: play ${story.story.title}${story.story.mutations.length > 0 ? `, a run with ${story.story.mutations.join(", ")} injected` : ""}`}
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
      {/* Columns, so the numbers read down each column in order, as the drawing numbers the transitions. */}
      <ol className="mt-3 columns-1 gap-x-6 text-sm md:columns-2 xl:columns-3" data-testid="transition-list">
        {l.edges.map((e) => {
          const key = transitionKey(e.from, e.to);
          const t = stories?.get(key);
          const on = active === key;
          return (
            <li
              key={key}
              className={`mb-1 flex min-w-0 break-inside-avoid items-baseline gap-x-2 rounded-sm px-1 py-0.5 ${on ? "bg-accent-bg" : ""}`}
              data-transition-key={key}
              data-active={on ? "true" : undefined}
            >
              <span
                className={`num inline-flex size-[18px] shrink-0 items-center justify-center self-center rounded-full border-[1.5px] text-[11px] font-semibold ${on ? "border-accent bg-accent text-accent-text" : t === undefined ? "border-control-border" : "border-accent"}`}
                aria-hidden="true"
              >
                {e.n}
              </span>
              <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                <span className="num text-xs">
                  {stateNames[e.from]} to {stateNames[e.to]} <span className="text-muted">on</span> {e.label}
                </span>
                {t === undefined ? (
                  <span className="text-xs text-muted">{stories === null ? "" : "no bundled story"}</span>
                ) : (
                  <a
                    className="text-xs"
                    href={hrefFor(t)}
                    onMouseEnter={() => { setActive(key); }}
                    onMouseLeave={() => { setActive(null); }}
                    onFocus={() => { setActive(key); }}
                    onBlur={() => { setActive(null); }}
                    onClick={(ev) => {
                      if (ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey) return;
                      ev.preventDefault();
                      onPlay(t);
                    }}
                  >
                    {t.story.title}
                  </a>
                )}
                {/* A clean run is preferred, so a story with a bug here means no clean bundled run takes this transition:
                    say so, so a normal step does not read as the bug. */}
                {t !== undefined && t.story.mutations.length > 0 && (
                  <span className="text-xs text-muted" data-testid={`injected-${key}`}>
                    {/* Sentences, not a parenthesis holding another (design review 7, finding 29). */}
                    Run with {t.story.mutations.join(", ")} injected: no clean bundled run takes this transition.
                    {key === DECLINE_KEY ? (
                      <>
                        {" "}Without a bug, send more than the balance in the <a href="?view=sandbox">sandbox</a>.
                      </>
                    ) : null}
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
