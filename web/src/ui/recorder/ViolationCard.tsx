import type { ViolationExplanation } from "../../engine/model/explain.ts";
import type { FreezeStep } from "../../engine/narration/steps.ts";
import { Button, Card, IconButton, ScrollFade, Shape, TextButton } from "../components/index.ts";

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
}

/** The freeze-frame card shown while playback is stopped on a violation. */
export function ViolationCard({ seq, text, steps, onStep, onCause, onReplay, onCopy, copied }: ViolationCardProps) {
  return (
    <Card edge="violation" aria-labelledby="violation-title" data-testid="violation-card" className="flex min-h-0 flex-1 flex-col">
      <ScrollFade className="flex-1">
        <h2 id="violation-title" className="flex items-start gap-2 text-md font-semibold">
          <span className="mt-1.5"><Shape tone="violation" size={12} /></span>
          <span>{text.headline}</span>
        </h2>
        <p className="mt-1 text-xs text-muted">
          Stopped at event <span className="num text-text">{seq}</span>. The numbers match the timeline.
        </p>
        <h3 className="ui-label mt-2">How it happened</h3>
        <ol className="mt-1 space-y-0.5 text-sm leading-snug" data-testid="violation-steps">
          {steps.map((s) => (
            <li key={s.seq} className="flex items-start gap-2">
              <span className="num mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--tl-highlight)] text-xs font-bold text-[var(--tl-bg)]" aria-hidden="true">
                {s.n}
              </span>
              <span className="min-w-0 flex-1">
                <span className="sr-only">Step {s.n}: </span>
                {s.text}{" "}
                <TextButton aria-label={`Go to step ${s.n}, event ${s.seq}`} onClick={() => { onStep(s.seq); }} data-testid={`violation-step-${s.n}`}>
                  <span className="num text-xs">#{s.seq}</span>
                </TextButton>
              </span>
            </li>
          ))}
        </ol>
        <p className="mt-2 text-sm text-muted">{text.detail}</p>
        <p className="mt-2 text-sm"><span className="font-semibold">Rule: </span>{text.rule}</p>
      </ScrollFade>
      {/* One row of actions, so all seven steps fit beside the timeline on a 768 px high screen. */}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button variant="primary" size="sm" icon="step-back" onClick={onCause} data-testid="step-to-cause">Step back to cause</Button>
        <Button size="sm" icon="jump-start" onClick={onReplay}>Replay</Button>
        <IconButton size="sm" variant="secondary" icon="copy" label={copied ? "Link copied" : "Copy link"} onClick={onCopy} />
      </div>

    </Card>
  );
}
