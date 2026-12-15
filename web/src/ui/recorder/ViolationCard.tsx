import type { ReactNode } from "react";
import type { ViolationExplanation } from "../../engine/model/explain.ts";
import type { FreezeStep } from "../../engine/narration/steps.ts";
import { eventName } from "../../engine/narration/position.ts";
import { Button, Card, ScrollFade, Shape, TextButton } from "../components/index.ts";

export interface ViolationCardProps {
  readonly seq: number;
  readonly text: ViolationExplanation;
  /** Numbered steps; the timeline draws the same numbers on their events. */
  readonly steps: readonly FreezeStep[];
  readonly onStep: (seq: number) => void;
  readonly onCause: () => void;
  readonly onReplay: () => void;
  readonly onCopy: () => void;
  readonly copied: boolean;
  /** Which checker caught the violation, where and when (Frozen.detected). */
  readonly detected?: string | null;
  /**
   * What the violation did to the run's money in one line, when money is not
   * conserved there ("Its consequence across the whole run: +105,312.23 INR
   * created, money not conserved."), so it reads with the card even where the
   * ledger's meter is below the fold.
   */
  readonly balance?: string | null;
  /** The conservation meter in small, under the balance, so the imbalance shows beside the steps. */
  readonly meter?: ReactNode;
  /**
   * Beside the timeline, above the folded inspector: the "How it happened"
   * line is for assistive technology only (the position readout names the
   * event it stopped at), so the steps, the explanation, the rule, and the
   * actions fit a 768 px high screen.
   */
  readonly tight?: boolean;
  /** Plays the same run with its injected bug turned off; null when the run injects none or the simulator failed. */
  readonly onWithoutBug?: (() => void) | null;
}

/** The freeze-frame card shown while playback is stopped on a violation. */
export function ViolationCard({ seq, text, steps, onStep, onCause, onReplay, onCopy, copied, detected = null, balance = null, meter = null, tight = false, onWithoutBug = null }: ViolationCardProps) {
  return (
    // The card is as tall as its text, with the actions directly under the
    // rule; only when the column is shorter than that does the text scroll.
    // Beside the timeline it keeps 12 px padding, so its text fits a 768 px high screen whole.
    <Card edge="violation" pad={tight ? "sm" : "md"} aria-labelledby="violation-title" data-testid="violation-card" className="flex min-h-0 flex-col">
      <ScrollFade className="flex-initial">
        <h2 id="violation-title" className={`flex items-start gap-2 text-base font-semibold ${tight ? "leading-snug" : ""}`}>
          <span className={tight ? "mt-1" : "mt-1.5"}><Shape tone="violation" size={12} /></span>
          <span>{text.headline}</span>
        </h2>
        {detected !== null && (
          <p className={`${tight ? "mt-0.5" : "mt-1"} text-sm font-semibold`} data-testid="violation-detected">
            {detected}
          </p>
        )}
        {balance !== null && (
          <p className={`num ${tight ? "mt-0.5" : "mt-1"} text-sm font-semibold text-violation`} data-testid="violation-balance">
            {balance}
          </p>
        )}
        {meter !== null && <div className={tight ? "mt-0.5" : "mt-1"}>{meter}</div>}
        <h3 className={tight ? "sr-only" : "mt-1.5 flex items-baseline justify-between gap-2"}>
          <span className="ui-label">How it happened</span>
          <span className="text-xs text-muted">stopped at <span className="num text-text">{eventName(seq)}</span></span>
        </h3>
        {/* 4 px between steps, so each reads as its own line where one wraps. */}
        <ol className={tight ? "mt-1 space-y-1 text-xs leading-4" : "mt-1.5 space-y-1 text-xs leading-snug"} data-testid="violation-steps">
          {steps.map((s) => (
            <li key={s.seq} className="flex items-start gap-2">
              <span className="num inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[var(--tl-highlight)] text-xs font-bold text-[var(--tl-on-highlight)]" aria-hidden="true">
                {s.n}
              </span>
              <span className="min-w-0 flex-1">
                <span className="sr-only">Freeze-frame step {s.n}: </span>
                {s.text}
              </span>
              {/* The event links sit in their own column, so a step's text never wraps for its link. */}
              <span className="shrink-0">
                <TextButton aria-label={`Go to freeze-frame step ${s.n}, ${eventName(s.seq)}`} onClick={() => { onStep(s.seq); }} data-testid={`violation-step-${s.n}`}>
                  <span className="num whitespace-nowrap text-xs">{eventName(s.seq)}</span>
                </TextButton>
              </span>
            </li>
          ))}
        </ol>
        <p className={tight ? "mt-1.5 text-xs leading-4 text-muted" : "mt-2 text-xs leading-snug text-muted"}>{text.detail}</p>
        <p className={tight ? "mt-1 text-xs leading-4" : "mt-1.5 text-xs leading-snug"}><span className="font-semibold">Rule: </span>{text.rule}</p>
      </ScrollFade>
      {/* One row of actions and small text, so the steps, the explanation, and the rule fit beside the timeline on a 768 px high screen. */}
      <div className={`${tight ? "mt-1.5" : "mt-2"} flex flex-wrap items-center gap-2`}>
        <Button size="sm" icon="step-back" onClick={onCause} data-testid="step-to-cause">Step back to cause</Button>
        <Button size="sm" icon="jump-start" onClick={onReplay}>Replay</Button>
        <Button size="sm" icon="copy" onClick={onCopy} data-testid="copy-link">{copied ? "Link copied" : "Copy link"}</Button>
        {onWithoutBug !== null && (
          <Button size="sm" icon="play" onClick={onWithoutBug} data-testid="without-bug">Same run without the bug</Button>
        )}
      </div>

    </Card>
  );
}
