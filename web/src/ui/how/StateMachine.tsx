import { useState, type ReactNode } from "react";
import { stateNames, SwitchState } from "../../gen/constants.ts";
import { diagramEdges } from "../../engine/model/stateDiagram.ts";
import type { LaidEdge } from "../../engine/model/stateLayout.ts";
import { transitionKey, type TransitionStory } from "../../engine/model/transitionStories.ts";
import { AppLink, plainClick } from "../components/index.ts";
import { StateDiagram } from "./StateDiagram.tsx";

/** A payer bank's decline of the reserve: the sandbox takes it with an amount over the payer's balance. */
const DECLINE_KEY = transitionKey(SwitchState.SwitchInitiated, SwitchState.SwitchFailed);

interface StoryLinkProps {
  readonly t: TransitionStory;
  readonly k: string;
  readonly hrefFor: (t: TransitionStory) => string;
  readonly setActive: (k: string | null) => void;
  readonly onPlay: (t: TransitionStory) => void;
}

/** A transition's story in the key: a link that plays it, and highlights the transition while pointed at. */
function StoryLink({ t, k, hrefFor, setActive, onPlay }: StoryLinkProps) {
  return (
    <a
      className="text-xs"
      href={hrefFor(t)}
      onMouseEnter={() => { setActive(k); }}
      onMouseLeave={() => { setActive(null); }}
      onFocus={() => { setActive(k); }}
      onBlur={() => { setActive(null); }}
      onClick={(ev) => {
        if (!plainClick(ev)) return;
        ev.preventDefault();
        onPlay(t);
      }}
    >
      {t.story.title}
    </a>
  );
}

export interface StateMachineProps {
  readonly stories: ReadonlyMap<string, TransitionStory> | null;
  readonly hrefFor: (t: TransitionStory) => string;
  readonly onPlay: (t: TransitionStory) => void;
  /** A sandbox API is configured, so the key may suggest trying a transition there. */
  readonly sandbox: boolean;
}

/**
 * The switch state machine of docs/PROTOCOL.md section 4, with a key that
 * lists every transition and its trigger. Each transition that a bundled
 * story takes is a link, in the drawing and in the key, that plays that
 * story in the recorder from just before the transition. The drawing and the
 * key number the transitions alike (on a phone the drawing shows only the
 * numbers), and pointing at one in either highlights it in both.
 */
export function StateMachine({ stories, hrefFor, onPlay, sandbox }: StateMachineProps) {
  const [active, setActive] = useState<string | null>(null);
  const keys = diagramEdges.map((e) => transitionKey(e.from, e.to));
  const linked = new Set(keys.filter((k) => stories?.has(k) === true));
  // Before the stories are read, no transition is drawn as without one.
  const faint = new Set(stories === null ? [] : keys.filter((k) => !linked.has(k)));
  const link = (e: LaidEdge, key: string, body: ReactNode) => {
    const story = stories?.get(key);
    if (story === undefined) return <g data-transition={key}>{body}</g>;
    return (
      <a
        href={hrefFor(story)}
        data-transition={key}
        aria-label={`${stateNames[e.from] ?? ""} to ${stateNames[e.to] ?? ""} on ${e.label}: play ${story.story.title}${story.story.mutations.length > 0 ? `, a run with ${story.story.mutations.join(", ")} injected` : ""}`}
        onMouseEnter={() => { setActive(key); }}
        onMouseLeave={() => { setActive(null); }}
        onFocus={() => { setActive(key); }}
        onBlur={() => { setActive(null); }}
        onClick={(ev) => {
          if (!plainClick(ev)) return;
          ev.preventDefault();
          onPlay(story);
        }}
        style={{ cursor: "pointer" }}
      >
        {body}
      </a>
    );
  };

  return (
    <div className="min-w-0">
      <StateDiagram
        label="Switch state machine. Each transition with a story is a link that plays it in the recorder."
        role="group"
        testId="state-machine"
        lit={active === null ? undefined : new Set([active])}
        faint={faint}
        linked={linked}
        wrap={link}
      />
      {/* Columns, so the numbers read down each column in order, as the drawing numbers the transitions. */}
      <ol className="mt-3 columns-1 gap-x-6 text-sm md:columns-2 xl:columns-3" data-testid="transition-list">
        {diagramEdges.map((edge, i) => {
          const e = { ...edge, n: i + 1 };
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
                className={`num inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center self-center rounded-full px-[3px] border-[1.5px] text-[11px] font-semibold ${on ? "border-accent bg-accent text-accent-text" : t === undefined ? "border-control-border" : "border-accent"}`}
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
                ) : t.story.mutations.length > 0 ? (
                  // A clean run is preferred, so a story with a bug here means no clean bundled run takes this
                  // transition. Say that first, with the sandbox where it can take it and one is configured, and offer the run with the bug
                  // after it, so a normal step does not read as the bug.
                  <span className="text-xs text-muted" data-testid={`injected-${key}`}>
                    No clean bundled story
                    {key === DECLINE_KEY && sandbox ? (
                      <>
                        ; try the <AppLink to={{ view: "sandbox" }}>sandbox</AppLink> with more than the balance.
                      </>
                    ) : (
                      "."
                    )}{" "}
                    Also in a run with {t.story.mutations.join(", ")} injected:{" "}
                    <StoryLink t={t} k={key} hrefFor={hrefFor} setActive={setActive} onPlay={onPlay} />
                  </span>
                ) : (
                  <StoryLink t={t} k={key} hrefFor={hrefFor} setActive={setActive} onPlay={onPlay} />
                )}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
